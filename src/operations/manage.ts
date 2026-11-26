import type { WtConfig } from '../config/schema.js'
import type { EnvironmentState } from '../state/store.js'
import type { ConfirmationHandler, ConfirmationRequest } from './confirmation.js'
import type { ProgressReporter } from './progress.js'
import { once } from 'node:events'
import { access, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline/promises'
import { configPath, loadConfig } from '../config/load.js'
import { cloneNamedVolumes, composeFilesForWorktree, docker, prepareVolumeCopy, resolveSourceVolumes, runCompose, writeVolumeOverride } from '../docker/compose.js'
import { git, repositoryInfo } from '../git/repository.js'
import { StateStore } from '../state/store.js'
import { formatConfirmation } from './confirmation.js'
import { copyConfiguredPaths } from './copy-paths.js'
import { startWithHooks, validateSourceHooks, validateWorktreeHooks } from './hooks.js'
import { checkInterrupted, currentSignal } from './process.js'
import { outputReporter, runStep } from './progress.js'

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

export async function listEnvironments(cwd: string) {
  const { store } = await context(cwd)
  const states = await store.list()
  if (states.length === 0)
    return []
  const output = await docker([
    'ps',
    '-a',
    '--filter',
    'label=com.docker.compose.project',
    '--format',
    '{{.Label "com.docker.compose.project"}}\t{{.State}}\t{{.Status}}',
  ], cwd)
  return states.map((state) => {
    const statuses = output.split('\n').map(row => row.split('\t')).filter(([project]) => project === state.projectName)
    const finished = statuses.filter(([, status, detail]) => status === 'exited' && detail?.startsWith('Exited (0)')).length
    const running = statuses.some(([, status]) => status === 'running')
    const dockerStatus = statuses.length === 0
      ? 'missing'
      : finished === statuses.length
        ? 'finished'
        : running && finished
          ? `running (${finished} exited)`
          : running ? 'running' : 'stopped'
    return { ...state, dockerStatus }
  })
}

export async function inspectEnvironment(name: string, cwd: string) {
  const { state } = await managed(name, cwd)
  const containers = await docker([
    'ps',
    '-a',
    '--filter',
    `label=com.docker.compose.project=${state.projectName}`,
    '--format',
    '{{.Names}}\t{{.Status}}',
  ], cwd)
  return {
    ...state,
    containers: containers.split('\n').filter(Boolean),
  }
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
  throw new Error('Current directory is not inside a managed worktree; pass a worktree name.')
}

export async function composeOperation(name: string, action: 'start' | 'stop' | 'restart' | 'docker', args: string[], cwd: string, progress?: ProgressReporter) {
  const { store } = await context(cwd)
  const unlock = action === 'docker'
    ? undefined
    : await store.lock('repository')
  try {
    const state = await store.get(name)
    return await runManagedCompose(state, action, args, progress)
  }
  finally { await unlock?.() }
}

async function runManagedCompose(state: EnvironmentState, action: 'start' | 'stop' | 'restart' | 'docker', args: string[], progress?: ProgressReporter) {
  const { name } = state
  if (!await exists(state.path))
    throw new Error(`Worktree directory is missing: ${state.path}`)
  const incomplete = state.status !== 'ready' && (state.status !== 'failed' || !await exists(state.overridePath))
  if (incomplete && action !== 'docker')
    throw new Error(`Worktree ${name} is ${state.status}. Run wt reset ${name} to retry setup or wt rm ${name} to remove it.`)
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

export async function removeEnvironment(name: string, cwd: string, force = false, confirm?: ConfirmationHandler, progress?: ProgressReporter) {
  const { store, state } = await managed(name, cwd)
  const here = await realpath(cwd)
  const target = await realpath(state.path).catch(() => resolve(state.path))
  const rel = relative(target, here)
  if (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
    throw new Error(`Current directory is inside ${target}; change directory before removing it.`)
  if (!force && !process.stdin.isTTY)
    throw new Error('wt rm requires an interactive terminal or --force.')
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
      note: `Uncommitted changes in the worktree and all data in its volumes will be lost. The branch ${state.branch} is kept.`,
      action: 'Remove',
    }
    if (!await requestConfirmation(request, confirm))
      return false
  }
  const unlock = await store.lock('repository')
  try {
    checkInterrupted()
    await checkUnchanged(store, state)
    await store.save({ ...state, status: 'removing' })
    await runStep(progress, 'Stopping and removing Compose containers', async () => downEnvironment(state, cwd, true))
    await runStep(progress, 'Removing cloned Docker volumes', async () => removeClonedVolumes(state, cwd))
    const registeredWorktrees = await git([
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ], cwd)
    if (registeredWorktrees.split('\0').includes(`worktree ${target}`)) {
      await runStep(progress, 'Removing Git worktree', async () => git([
        'worktree',
        'remove',
        '--force',
        state.path,
      ], cwd))
    }
    if (await exists(target))
      throw new Error(`Unregistered worktree directory still exists at ${target}. Move it out of the way and retry wt rm ${name}.`)
    if (await exists(state.overridePath))
      await unlink(state.overridePath)
    await store.remove(name)
    return true
  }
  finally { await unlock() }
}

export async function resetEnvironment(name: string, cwd: string, force = false, confirm?: ConfirmationHandler, progress?: ProgressReporter) {
  const { store, state } = await managed(name, cwd)
  if (!await exists(state.path))
    throw new Error(`Worktree directory is missing: ${state.path}. Run wt rm ${name} to clean up its resources.`)
  const sourceRoot = await realpath(state.sourceWorktreePath).catch((error: unknown) => {
    throw new Error(`Source worktree ${state.sourceWorktreePath} is unavailable. Restore it before resetting ${name}.`, { cause: error })
  })
  const fallback = state.configurationPath === undefined
    ? (await context(cwd)).repositoryRoot
    : sourceRoot
  const config = await loadConfig(sourceRoot, state.configurationPath === undefined
    ? await configPath(sourceRoot, fallback)
    : state.configurationPath)
  for (const path of config.copy) await access(resolve(sourceRoot, path))
  await validateWorktreeHooks(config.hooks, state.path, path => config.copy.some(entry => path === entry || path.startsWith(`${entry}/`))
    ? sourceRoot
    : state.path)
  await validateSourceHooks(config.hooks, sourceRoot)
  if (!force && !process.stdin.isTTY)
    throw new Error('wt reset requires an interactive terminal or --force.')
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
  const unlock = await store.lock('repository')
  try {
    checkInterrupted()
    await checkUnchanged(store, state)
    if (state.status === 'removing')
      throw new Error(`Removal of ${name} is incomplete. Retry wt rm ${name}.`)
    await resetLocked({ ...state, sourceWorktreePath: sourceRoot }, store, config, cwd, progress)
    return true
  }
  finally { await unlock() }
}

async function resetLocked(state: EnvironmentState, store: StateStore, config: WtConfig, cwd: string, progress?: ProgressReporter) {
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
    const volumes = await runStep(progress, 'Cloning fresh Docker volumes', async () => cloneNamedVolumes(sources, state, sourceRoot, image, async (volume) => {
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
    await startWithHooks(config.hooks, {
      ...current,
      targetComposeFiles,
      sourceComposeFiles: [
        ...state.composeFiles,
        ...(source
          ? [source.overridePath]
          : []),
      ],
    }, progress)
    await runStep(progress, 'Removing old cloned Docker volumes', async () => removeClonedVolumes(current, cwd, Object.values(volumes)))
    const { error: _error, retiredVolumes: _retired, ...ready } = current
    await store.save({ ...ready, status: 'ready' })
  }
  catch (error) {
    await store.save({ ...current, status: 'failed', error: (error as Error).message })
    throw error
  }
}

async function exists(path: string) {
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

async function checkUnchanged(store: StateStore, state: EnvironmentState) {
  if (JSON.stringify(await store.get(state.name)) !== JSON.stringify(state))
    throw new Error(`Worktree ${state.name} changed while waiting. Retry the command.`)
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

async function requestConfirmation(request: ConfirmationRequest, confirm?: ConfirmationHandler) {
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
