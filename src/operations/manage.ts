import type { WtConfig } from '../config/schema.js'
import type { EnvironmentState } from '../state/store.js'
import type { ConfirmationHandler, ConfirmationRequest } from './confirmation.js'
import type { HookLayer } from './hooks.js'
import type { ProgressReporter } from './progress.js'
import { once } from 'node:events'
import { access, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline/promises'
import { isDeepStrictEqual } from 'node:util'
import { configPath, loadConfig } from '../config/load.js'
import { cloneNamedVolumes, composeFilesForWorktree, docker, prepareVolumeCopy, resolveSourceVolumes, runCompose, writeVolumeOverride } from '../docker/compose.js'
import { projectContainers } from '../docker/containers.js'
import { containerAddresses, orbstackNetwork } from '../docker/orbstack.js'
import { WtError } from '../errors.js'
import { repositoryInfo } from '../git/repository.js'
import { AttachedStore, StateStore } from '../state/store.js'
import { formatConfirmation } from './confirmation.js'
import { copyConfiguredPaths } from './copy-paths.js'
import { resetHooks, startWithHooks, validateWorktreeHooks } from './hooks.js'
import { sourceLock, withLocks, worktreeLock } from './locks.js'
import { checkInterrupted, currentSignal } from './process.js'
import { cloneLabel, outputReporter, runStep } from './progress.js'
import { removeGitWorktree } from './remove-worktree.js'

async function context(cwd: string) {
  const info = await repositoryInfo(cwd)
  return {
    ...info,
    store: new StateStore(info.gitCommonDir),
  }
}

async function managed(name: string, cwd: string) {
  const { store } = await context(cwd)
  const state = await store.get(name)
  return { store, state }
}

async function removeOwnedVolume(volume: string, repositoryId: string, name: string, cwd: string) {
  let labels: Record<string, string> | null
  try {
    const raw = await docker([
      'volume',
      'inspect',
      '--format',
      '{{json .Labels}}',
      volume,
    ], cwd)
    labels = JSON.parse(raw || 'null') as Record<string, string> | null
  }
  catch (error) {
    if (/no such volume/i.test((error as Error).message))
      return
    throw error
  }
  if (labels?.['com.wt.repository'] !== repositoryId || labels['com.wt.worktree'] !== name)
    throw new Error(`Refusing to remove volume ${volume}: ownership labels do not match this environment.`)
  await docker(['volume', 'rm', volume], cwd)
}

async function removeClonedVolumes(state: EnvironmentState, cwd: string, keep: string[] = []) {
  const discovered = await docker([
    'volume',
    'ls',
    '--format',
    '{{.Name}}',
    '--filter',
    `label=com.wt.repository=${state.repositoryId}`,
    '--filter',
    `label=com.wt.worktree=${state.name}`,
  ], cwd)
  const volumes = new Set([
    ...Object.values(state.volumes),
    ...state.retiredVolumes ?? [],
    ...discovered.split('\n').filter(Boolean),
  ])
  for (const volume of keep)
    volumes.delete(volume)
  for (const volume of volumes)
    await removeOwnedVolume(volume, state.repositoryId, state.name, cwd)
}

/**
 * Lists the managed environments with the status of their Compose project.
 * It asks Docker only when there are environments and no `dockerStatus`
 * lookup is given.
 */
export async function listEnvironments(cwd: string, dockerStatus?: (projectName: string) => string) {
  const { store } = await context(cwd)
  const states = await store.list()
  if (states.length === 0)
    return []
  const status = dockerStatus ?? await dockerStatuses(cwd)
  return Promise.all(states.map(async state => ({
    ...state,
    dockerStatus: status(state.projectName),
    nested: await listedNestedWorktree(state),
  })))
}

/** Reads all Compose containers once and returns a summary lookup by project name. */
export async function dockerStatuses(cwd: string, timeout?: number) {
  const output = await docker([
    'ps',
    '-a',
    '--filter',
    'label=com.docker.compose.project',
    '--format',
    '{{.Label "com.docker.compose.project"}}\t{{.State}}\t{{.Status}}',
  ], cwd, { timeout })
  const rows = output.split('\n').map((row) => {
    const [project, state = '', status = ''] = row.split('\t')
    return { project, state, status }
  })
  return (projectName: string) => summarizeContainers(rows.filter(({ project }) => project === projectName))
}

/** The `dockerStatus` of a project from the Docker state and status of its containers. */
export function summarizeContainers(containers: readonly { state: string, status: string }[]) {
  const finished = containers.filter(({ state, status }) => state === 'exited' && status.startsWith('Exited (0)')).length
  const running = containers.some(({ state }) => state === 'running')
  return containers.length === 0
    ? 'missing'
    : finished === containers.length
      ? 'finished'
      : running && finished
        ? `running (${finished} exited)`
        : running ? 'running' : 'stopped'
}

export async function inspectEnvironment(name: string, cwd: string) {
  const { state } = await managed(name, cwd)
  const [details, nested] = await Promise.all([
    inspectState(state, cwd),
    listedNestedWorktree(state),
  ])
  return { ...details, nested }
}

export async function inspectState(state: EnvironmentState, cwd: string) {
  return {
    ...state,
    containers: await inspectProject(state.projectName, cwd),
  }
}

/** The containers of a Compose project in Compose file order, with their OrbStack addresses when Docker runs on OrbStack. */
export async function inspectProject(projectName: string, cwd: string) {
  const [containers, network] = await Promise.all([
    projectContainers(projectName, cwd),
    orbstackNetwork(cwd),
  ])
  const addresses = network && containerAddresses(containers, projectName, network)
  return addresses
    ? containers.map((container, index) => ({ ...container, address: addresses[index] }))
    : containers
}

export async function resolveEnvironmentName(name: string | undefined, cwd: string) {
  if (name !== undefined)
    return name
  const { root, store } = await context(cwd)
  const here = await realpath(root)
  for (const state of await store.list()) {
    const path = await realpath(state.path).catch(() => resolve(state.path))
    if (path === here)
      return state.name
  }
  throw new WtError('not_in_worktree', 'Current directory is not inside a managed worktree; pass a worktree name.')
}

export async function composeOperation(name: string, action: 'start' | 'stop' | 'restart' | 'docker', args: string[], cwd: string, progress?: ProgressReporter) {
  const { store } = await context(cwd)
  const unlock = action === 'docker'
    ? undefined
    : await store.lockWorktree(name)
  try {
    const state = await store.get(name)
    return await runManagedCompose(state, action, args, progress)
  }
  finally { await unlock?.() }
}

export async function runManagedCompose(state: EnvironmentState, action: 'start' | 'stop' | 'restart' | 'docker', args: string[], progress?: ProgressReporter) {
  const { name } = state
  if (!await exists(state.path))
    throw new Error(`Worktree directory is missing: ${state.path}`)
  const incomplete = state.status !== 'ready' && (state.status !== 'failed' || !await exists(state.overridePath))
  if (incomplete && action !== 'docker')
    throw new WtError('not_ready', `Worktree ${name} is ${state.status}. Run wt reset ${name} to retry setup or wt rm ${name} to remove it.`)
  const files = await composeFilesForWorktree(state.composeFiles, state.sourceWorktreePath, state.path)
  const command = action === 'docker'
    ? args
    : action === 'start'
      ? ['up', '-d']
      : action === 'stop'
        ? ['stop']
        : ['restart']
  const labels = {
    start: 'Starting Docker Compose services',
    stop: 'Stopping Docker Compose services',
    restart: 'Restarting Docker Compose services',
    docker: `Running docker compose ${args.join(' ')}`,
  }
  return runStep(progress, labels[action], async () => runCompose(state, files, command, {
    inherit: action === 'docker',
    onOutput: outputReporter(progress, labels[action]),
  }))
}

/**
 * Refuses to change an environment that hosts a worktree of another
 * repository. That worktree is removed or reset from its own repository so its
 * changes are checked and its hooks run.
 */
export async function checkNotHosting(state: EnvironmentState, command: 'rm' | 'reset') {
  const nested = await nestedWorktree(state)
  if (nested === undefined)
    return
  throw new Error(`Worktree ${state.name} hosts ${nested.path}. Run wt ${command} ${nested.name} from that repository instead.`)
}

/** The worktree of a nested repository that a host environment runs. */
export interface NestedWorktree {
  /** The nested repository's checkout that created the worktree, where `wt rm` and `wt reset` of it run. */
  repository: string
  /** The nested repository's Git common directory. */
  gitCommonDir: string
  /** The worktree name in the nested repository. */
  name: string
  /** The nested checkout inside the host worktree. */
  path: string
}

/** The host environment of a worktree of a nested repository, the reverse of {@link NestedWorktree}. */
export interface HostWorktree {
  /** The environment name in the host repository. */
  name: string
  /** The host worktree, or `-` when its environment is missing. */
  path: string
  /** The host repository's main checkout, where `wt` runs for the host environment. */
  repository: string
  /** The host repository's Git common directory. */
  gitCommonDir: string
}

/**
 * The worktree of a nested repository that the environment hosts, or
 * `undefined` when it hosts none or that worktree's state is gone.
 */
export async function nestedWorktree(state: EnvironmentState): Promise<NestedWorktree | undefined> {
  const { attachment } = state
  if (attachment === undefined)
    return undefined
  const nested = await new AttachedStore(attachment.gitCommonDir).find(attachment.name)
  return nested && {
    repository: nested.sourceWorktreePath,
    gitCommonDir: attachment.gitCommonDir,
    name: nested.name,
    path: nested.path,
  }
}

/**
 * The nested worktree for `wt ls` and `wt info`. An unreadable state of the
 * nested worktree is reported on stderr and left out, so it cannot break the
 * output for the host repository.
 */
async function listedNestedWorktree(state: EnvironmentState) {
  return nestedWorktree(state).catch((error: unknown) => {
    process.stderr.write(`Skipping the nested worktree of ${state.name}: ${(error as Error).message}\n`)
    return undefined
  })
}

export async function removeEnvironment(name: string, cwd: string, force = false, confirm?: ConfirmationHandler, progress?: ProgressReporter) {
  const { store, state } = await managed(name, cwd)
  await checkNotHosting(state, 'rm')
  const here = await realpath(cwd)
  const target = await realpath(state.path).catch(() => resolve(state.path))
  const rel = relative(target, here)
  if (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
    throw new WtError('inside_worktree', `Current directory is inside ${target}; change directory before removing it.`)
  if (!force && confirm === undefined && !process.stdin.isTTY)
    throw new WtError('confirmation_required', 'wt rm requires an interactive terminal or --force. Run it with --dry-run to see what it removes.')
  const dependents = (await store.list()).filter(item => item.sourceProject === state.projectName)
  if (!force) {
    const request = {
      title: `Remove worktree ${name}?`,
      details: [
        { label: 'Directory', value: target },
        { label: 'Compose project', value: state.projectName },
        { label: 'Volumes', value: Object.values(state.volumes).join(', ') || 'none' },
        ...dependents.map(item => ({ label: 'Dependent worktree (reset will fail)', value: item.name })),
      ],
      note: `Uncommitted changes in the worktree and all data in its volumes will be lost.${state.branch === ''
        ? ''
        : ` The branch ${state.branch} is kept.`}`,
      action: 'Remove',
    }
    if (!await requestConfirmation(request, confirm))
      return false
  }
  return withLocks([
    worktreeLock(store, name),
  ], async () => {
    await checkUnchanged(store, state)
    await removeLocked(state, store, cwd, progress)
    return true
  })
}

/**
 * Removes the environment's containers, cloned volumes, Git worktree, and
 * state while the worktree's lock is held. It takes the repository lock only
 * to unregister the Git worktree. `cwd` must be inside the environment's
 * repository. `retryName` is shown when the directory remains.
 */
export async function removeLocked(state: EnvironmentState, store: StateStore, cwd: string, progress?: ProgressReporter, retryName = state.name) {
  await store.save({ ...state, status: 'removing' })
  await runStep(progress, 'Stopping and removing Compose containers', async () => downEnvironment(state, cwd, true))
  await runStep(progress, 'Removing cloned Docker volumes', async () => removeClonedVolumes(state, cwd))
  await removeGitWorktree(store, state.path, cwd, { label: 'Removing Git worktree', retryName, progress })
  if (await exists(state.overridePath))
    await unlink(state.overridePath)
  await store.remove(state.name)
}

export async function resetEnvironment(name: string, cwd: string, force = false, confirm?: ConfirmationHandler, progress?: ProgressReporter) {
  const { store, state } = await managed(name, cwd)
  await checkNotHosting(state, 'reset')
  const { sourceRoot, config } = await prepareReset(state, cwd)
  if (!force && confirm === undefined && !process.stdin.isTTY)
    throw new WtError('confirmation_required', 'wt reset requires an interactive terminal or --force. Run it with --dry-run to see what it replaces.')
  if (!force) {
    const request = {
      title: `Reset worktree ${name}?`,
      details: [
        { label: 'Directory', value: state.path },
        { label: 'Replaced paths', value: config.copy.join(', ') || 'none' },
        { label: 'Recreated volumes', value: Object.values(state.volumes).join(', ') || 'none' },
      ],
      note: `These paths and volumes are overwritten with fresh copies from ${sourceRoot}. Other files in the worktree are left alone.`,
      action: 'Reset',
    }
    if (!await requestConfirmation(request, confirm))
      return false
  }
  return withLocks([
    worktreeLock(store, name),
    sourceLock(store, state.sourceProject, name),
  ], async () => {
    await checkUnchanged(store, state)
    if (state.status === 'removing')
      throw new WtError('not_ready', `Removal of ${name} is incomplete. Retry wt rm ${name}.`)
    await resetLocked({ ...state, sourceWorktreePath: sourceRoot }, store, config, cwd, { progress })
    return true
  })
}

/**
 * Loads the configuration an environment was created with and checks that
 * its copy paths and hooks are available before a reset.
 */
export async function prepareReset(state: EnvironmentState, cwd: string, retryName = state.name) {
  if (!await exists(state.path))
    throw new Error(`Worktree directory is missing: ${state.path}. Run wt rm ${retryName} to clean up its resources.`)
  const sourceRoot = await realpath(state.sourceWorktreePath).catch((error: unknown) => {
    throw new Error(`Source worktree ${state.sourceWorktreePath} is unavailable. Restore it before resetting ${retryName}.`, { cause: error })
  })
  const fallback = state.configurationPath === undefined
    ? (await context(cwd)).repositoryRoot
    : sourceRoot
  const config = await loadConfig(sourceRoot, state.configurationPath === undefined
    ? await configPath(sourceRoot, fallback)
    : state.configurationPath)
  await validateCopyAndHooks(config, sourceRoot, state.path)
  return { sourceRoot, config }
}

/** Checks a configuration's copy paths and the executable worktree hooks a reset runs. */
export async function validateCopyAndHooks(config: WtConfig, sourceRoot: string, path: string) {
  for (const entry of config.copy) await access(resolve(sourceRoot, entry))
  await validateWorktreeHooks(config.hooks, path, hook => config.copy.some(entry => hook === entry || hook.startsWith(`${entry}/`))
    ? sourceRoot
    : path)
}

/**
 * Refreshes the environment's volumes and copied files and runs its worktree
 * hooks again while the locks of the worktree and its managed source are held.
 * `nested` adds hook layers for a checkout of another repository inside the
 * environment.
 */
export async function resetLocked(state: EnvironmentState, store: StateStore, config: WtConfig, cwd: string, { progress, nested }: { progress?: ProgressReporter, nested?: (environment: Parameters<typeof startWithHooks>[1]) => HookLayer[] } = {}) {
  const { sourceWorktreePath: sourceRoot } = state
  const current = {
    ...state,
    retiredVolumes: [
      ...state.retiredVolumes ?? [],
    ],
  }
  const source = (await store.list()).find(item => item.projectName === state.sourceProject)
  const sources = await resolveSourceVolumes(state.sourceProject, sourceRoot, state.composeFiles, source?.volumes, state.volumes)
  const image = Object.keys(sources).length
    ? await prepareVolumeCopy(sourceRoot)
    : ''
  await store.save({ ...current, status: 'resetting' })
  try {
    const volumes = await runStep(progress, cloneLabel('Cloning fresh Docker volumes', config.volumes.pause_source), async () => cloneNamedVolumes(sources, state, sourceRoot, { image, pauseSource: config.volumes.pause_source }, async (volume) => {
      current.retiredVolumes.push(volume)
      await store.save({ ...current, status: 'resetting' })
    }))
    await runStep(progress, 'Stopping Docker Compose services', async () => downEnvironment(state, cwd, false))
    if (config.copy.length > 0)
      await runStep(progress, 'Refreshing configured files', async () => copyConfiguredPaths(sourceRoot, state.path, config.copy))
    await validateWorktreeHooks(config.hooks, state.path)
    await writeVolumeOverride(state.overridePath, volumes)
    const refreshed = new Set(Object.values(volumes))
    current.retiredVolumes = [
      ...current.retiredVolumes.filter(volume => !refreshed.has(volume)),
      ...Object.values(state.volumes),
    ]
    current.volumes = volumes
    await store.save({ ...current, status: 'resetting' })
    const targetComposeFiles = await composeFilesForWorktree(state.composeFiles, sourceRoot, state.path)
    const environment = {
      ...current,
      targetComposeFiles,
      sourceComposeFiles: [
        ...state.composeFiles,
        ...(source
          ? [source.overridePath]
          : []),
      ],
    }
    const layers = nested?.(environment).map(layer => ({
      ...layer,
      hooks: resetHooks(layer.hooks),
    }))
    await startWithHooks(resetHooks(config.hooks), environment, progress, layers)
    await runStep(progress, 'Removing old cloned Docker volumes', async () => removeClonedVolumes(current, cwd, Object.values(volumes)))
    const { error: _error, retiredVolumes: _retired, ...ready } = current
    await store.save({ ...ready, status: 'ready' })
  }
  catch (error) {
    await store.save({ ...current, status: 'failed', error: (error as Error).message })
    throw error
  }
}

export async function exists(path: string) {
  try {
    await access(path)
    return true
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return false
    throw error
  }
}

/**
 * Throws `changed` when the saved state differs from `state`, which was read
 * before the command waited for its locks. Key order does not matter, and a
 * property set to `undefined` counts as absent, as `save` leaves it out.
 */
export async function checkUnchanged<T extends { name: string }>(store: { get: (name: string) => Promise<T> }, state: T) {
  const asSaved = (value: T): unknown => JSON.parse(JSON.stringify(value))
  if (!isDeepStrictEqual(asSaved(await store.get(state.name)), asSaved(state)))
    throw new WtError('changed', `Worktree ${state.name} changed while waiting. Retry the command.`)
}

async function downEnvironment(state: EnvironmentState, cwd: string, removeImages: boolean) {
  const filter = `label=com.docker.compose.project=${state.projectName}`
  const containers = (await docker(['ps', '-aq', '--filter', filter], cwd)).split(/\s+/).filter(Boolean)
  if (containers.length) {
    await docker(['stop', ...containers], cwd)
    await docker(['rm', '--volumes', ...containers], cwd)
  }
  for (const resource of ['network', 'volume']) {
    const names = (await docker([
      resource,
      'ls',
      '--filter',
      filter,
      '--format',
      '{{.Name}}',
    ], cwd)).split(/\s+/).filter(Boolean)
    if (names.length)
      await docker([resource, 'rm', ...names], cwd)
  }
  if (removeImages) {
    const images = (await docker([
      'image',
      'ls',
      '--filter',
      filter,
      '--format',
      '{{.Repository}}:{{.Tag}}',
    ], cwd)).split(/\s+/).filter(image => image.startsWith(`${state.projectName}-`) && !image.endsWith(':<none>'))
    if (images.length)
      await docker(['image', 'rm', ...images], cwd)
  }
}

export async function requestConfirmation(request: ConfirmationRequest, confirm?: ConfirmationHandler) {
  checkInterrupted()
  if (confirm)
    return confirm(request)
  process.stderr.write(formatConfirmation(request))
  const input = createInterface({ input: process.stdin, terminal: false })
  try {
    const signal = currentSignal()
    const answer = await Promise.race([
      input.question('', { signal }),
      once(input, 'close', { signal }).then(() => ''),
    ])
    return /^y(?:es)?$/i.test(answer.trim())
  }
  finally { input.close() }
}
