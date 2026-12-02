import type { WtConfig } from '../config/schema.js'
import type { AttachedState, EnvironmentState } from '../state/store.js'
import type { ConfirmationHandler } from './confirmation.js'
import type { CreateOptions, NestedCheckout } from './create.js'
import type { HookEnvironment, HookLayer } from './hooks.js'
import type { ProgressReporter } from './progress.js'
import { access, lstat, mkdir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { loadConfig } from '../config/load.js'
import { worktreeResourceName } from '../docker/compose.js'
import { WtError } from '../errors.js'
import { git, repositoryInfo } from '../git/repository.js'
import { AttachedStore, StateStore } from '../state/store.js'
import { copyConfiguredPaths } from './copy-paths.js'
import { createManagedEnvironment, loadCreateConfig, planCheckout, validateHookRevision } from './create.js'
import { validateSourceHooks, validateWorktreeHooks } from './hooks.js'
import { sourceLock, withLocks, worktreeLock } from './locks.js'
import { checkUnchanged, exists, prepareReset, removeLocked, requestConfirmation, resetLocked, validateCopyAndHooks } from './manage.js'
import { runStep } from './progress.js'

type RepositoryInfo = Awaited<ReturnType<typeof repositoryInfo>>

/** An attached worktree with the stores of the repository it belongs to. */
export interface AttachedTarget {
  state: AttachedState
  attached: AttachedStore
  /** Holds the locks of the attached worktree's repository. */
  store: StateStore
}

function isInside(parent: string, child: string) {
  const path = relative(parent, child)
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

async function locateHost(root: string, path: string, progress?: ProgressReporter) {
  const hostPath = resolve(root, path)
  const host = await runStep(progress, `Locating host checkout ${hostPath}`, async () => repositoryInfo(hostPath).catch((error: unknown) => {
    throw new Error(`host.path ${path} does not point to a Git checkout: ${hostPath}`, { cause: error })
  }))
  if (await realpath(hostPath) !== host.root)
    throw new Error(`host.path must point to the root of a Git checkout; ${hostPath} is inside ${host.root}.`)
  const mountPath = relative(host.root, root)
  if (!isInside(host.root, root))
    throw new Error(`This checkout must be inside its host checkout ${host.root}.`)
  return { host, mountPath }
}

/**
 * Hook layer of an attached worktree. Its hooks address the host environment
 * through Compose variables and run in the attached checkouts.
 */
export function attachedLayer(config: WtConfig, state: AttachedState, environment: HookEnvironment): HookLayer {
  return {
    scope: basename(state.mountPath),
    hooks: config.hooks,
    environment: {
      ...environment,
      name: state.name,
      branch: state.branch,
      path: state.path,
      sourceWorktreePath: state.sourceWorktreePath,
      variables: {
        HOST_WORKTREE_NAME: worktreeResourceName(environment.name),
        HOST_WORKTREE_ORIGINAL_NAME: environment.name,
        HOST_WORKTREE_PATH: environment.path,
        HOST_SOURCE_WORKTREE_PATH: environment.sourceWorktreePath,
      },
    },
  }
}

async function checkAbsent(path: string) {
  try {
    await lstat(path)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return
    throw error
  }
  throw new Error(`The host worktree already contains ${path}. Remove it from the host repository or stop tracking it there.`)
}

/**
 * Creates a worktree of this repository nested in a new detached worktree of
 * its host repository, with the host's Docker environment. The host checkout
 * gets no branch; the attached worktree gets the requested one. The attached
 * worktree stays locked while it is set up.
 */
export async function createAttached(
  name: string,
  options: CreateOptions,
  settings: { repository: RepositoryInfo, config: WtConfig, configurationPath: string | null },
  progress?: ProgressReporter,
) {
  const store = new StateStore(settings.repository.gitCommonDir)
  return withLocks([
    worktreeLock(store, name),
  ], async () => createAttachedLocked(name, options, store, settings, progress))
}

async function createAttachedLocked(
  name: string,
  options: CreateOptions,
  store: StateStore,
  { repository, config, configurationPath }: { repository: RepositoryInfo, config: WtConfig, configurationPath: string | null },
  progress?: ProgressReporter,
) {
  const { root, gitCommonDir } = repository
  const { host, mountPath } = await locateHost(root, config.host!.path, progress)
  const attached = new AttachedStore(gitCommonDir)
  if ((await attached.list()).some(item => item.name.toLowerCase() === name.toLowerCase()))
    throw new WtError('already_exists', `Worktree ${name} is already managed.`)
  const plan = await planCheckout(name, options, root, progress)
  await validateHookRevision(config, root, plan.revision)
  await validateSourceHooks(config.hooks, root)
  for (const path of config.copy) await access(resolve(root, path))
  const hostName = `${worktreeResourceName(basename(mountPath)) || 'attached'}/${name}`
  const hostStore = new StateStore(host.gitCommonDir)
  let state: AttachedState | undefined
  try {
    const hostConfig = await loadCreateConfig(host, progress)
    if (hostConfig.config.host !== undefined)
      throw new Error(`The host checkout ${host.root} sets host itself; nested hosts are not supported.`)
    const nested: NestedCheckout = {
      retryName: name,
      planned: async (target) => {
        state = {
          schemaVersion: 1,
          name,
          path: join(target, mountPath),
          branch: plan.branch,
          sourceWorktreePath: root,
          configurationPath,
          mountPath,
          host: { gitCommonDir: host.gitCommonDir, repositoryRoot: host.repositoryRoot, name: hostName },
          status: 'creating',
        }
        await attached.save(state)
        return { gitCommonDir, name, path: state.path }
      },
      checkedOut: async () => {
        const { path } = state!
        await checkAbsent(path)
        await mkdir(dirname(path), { recursive: true })
        await store.withRepositoryLock(async () => runStep(progress, `Creating Git worktree ${name} at ${mountPath}`, async () => git(plan.args(path), root)))
        if (config.copy.length > 0)
          await runStep(progress, `Copying configured files into ${mountPath}`, async () => copyConfiguredPaths(root, path, config.copy))
        await validateWorktreeHooks(config.hooks, path)
      },
      layers: environment => [
        attachedLayer(config, state!, environment),
      ],
    }
    const result = await createManagedEnvironment(hostName, { detach: true, from: config.host!.from }, host, hostStore, { ...hostConfig, nested, progress })
    await attached.save({ ...state!, status: 'ready' })
    return { path: state!.path, projectName: result.projectName }
  }
  catch (error) {
    if (state !== undefined) {
      if (await hostStore.find(hostName) === undefined)
        await attached.remove(name)
      else
        await attached.save({ ...state, status: 'failed', error: (error as Error).message })
    }
    throw error
  }
}

async function hostOf(state: AttachedState) {
  const store = new StateStore(state.host.gitCommonDir)
  return { store, host: await store.find(state.host.name) }
}

async function uncommittedChanges(path: string) {
  if (!await exists(path))
    return 0
  return (await git(['status', '--porcelain'], path)).split('\n').filter(Boolean).length
}

async function isRegistered(path: string, cwd: string) {
  const target = await realpath(path).catch(() => resolve(path))
  const listed = await git([
    'worktree',
    'list',
    '--porcelain',
    '-z',
  ], cwd)
  return listed.split('\0').includes(`worktree ${target}`)
}

/**
 * Removes the attached worktree, then its host worktree and Docker
 * environment. The attached branch is kept.
 */
export async function removeAttached({ state, attached, store }: AttachedTarget, cwd: string, force = false, confirm?: ConfirmationHandler, progress?: ProgressReporter) {
  const { name } = state
  const { store: hostStore, host } = await hostOf(state)
  const outer = await realpath(host?.path ?? state.path).catch(() => resolve(host?.path ?? state.path))
  const here = await realpath(cwd)
  if (here === outer || isInside(outer, here))
    throw new WtError('inside_worktree', `Current directory is inside ${outer}; change directory before removing it.`)
  if (!force && confirm === undefined && !process.stdin.isTTY)
    throw new WtError('confirmation_required', 'wt rm requires an interactive terminal or --force. Run it with --dry-run to see what it removes.')
  if (!force) {
    const changes = await uncommittedChanges(state.path)
    const request = {
      title: `Remove worktree ${name}?`,
      details: [
        { label: 'Directory', value: state.path },
        ...(changes > 0
          ? [
              { label: 'Uncommitted changes', value: `${changes} ${changes === 1
                ? 'file'
                : 'files'}` },
            ]
          : []),
        ...(host !== undefined
          ? [
              { label: 'Host worktree', value: host.path },
              { label: 'Compose project', value: host.projectName },
              { label: 'Volumes', value: Object.values(host.volumes).join(', ') || 'none' },
            ]
          : []),
      ],
      note: `Uncommitted changes in both checkouts and all data in the host's volumes will be lost. The branch ${state.branch} is kept.`,
      action: 'Remove',
    }
    if (!await requestConfirmation(request, confirm))
      return false
  }
  await withLocks([
    worktreeLock(store, name),
    worktreeLock(hostStore, state.host.name),
  ], async () => {
    await checkUnchanged(attached, state)
    await attached.save({ ...state, status: 'removing' })
    await store.withRepositoryLock(async () => {
      if (await isRegistered(state.path, state.sourceWorktreePath)) {
        await runStep(progress, `Removing Git worktree ${name}`, async () => git([
          'worktree',
          'remove',
          '--force',
          state.path,
        ], state.sourceWorktreePath))
      }
      else if (await exists(state.path)) {
        throw new Error(`Unregistered directory still exists at ${state.path}. Move it out of the way and retry wt rm ${name}.`)
      }
    })
    const current = await hostStore.find(state.host.name)
    if (current !== undefined)
      await removeLocked(current, hostStore, state.host.repositoryRoot, progress, name)
    await attached.remove(name)
  })
  return true
}

/**
 * Resets the host environment and refreshes the attached worktree's copied
 * files. The hooks of both run again, the attached ones after the host's.
 */
export async function resetAttached({ state, attached, store }: AttachedTarget, force = false, confirm?: ConfirmationHandler, progress?: ProgressReporter) {
  const { name } = state
  const { store: hostStore, host } = await hostOf(state)
  if (host === undefined)
    throw new Error(`Host environment ${state.host.name} is missing. Run wt rm ${name} to clean up.`)
  if (!await exists(state.path))
    throw new Error(`Worktree directory is missing: ${state.path}. Run wt rm ${name} to clean up its resources.`)
  const sourceRoot = await realpath(state.sourceWorktreePath)
  const config = await loadConfig(sourceRoot, state.configurationPath)
  const { sourceRoot: hostSource, config: hostConfig } = await prepareReset(host, state.host.repositoryRoot, name)
  await validateCopyAndHooks(config, sourceRoot, state.path)
  if (!force && confirm === undefined && !process.stdin.isTTY)
    throw new WtError('confirmation_required', 'wt reset requires an interactive terminal or --force. Run it with --dry-run to see what it replaces.')
  if (!force) {
    const request = {
      title: `Reset worktree ${name}?`,
      details: [
        { label: 'Directory', value: state.path },
        { label: 'Host worktree', value: host.path },
        { label: 'Replaced paths', value: [
          ...hostConfig.copy,
          ...config.copy.map(path => `${state.mountPath}/${path}`),
        ].join(', ') || 'none' },
        { label: 'Recreated volumes', value: Object.values(host.volumes).join(', ') || 'none' },
      ],
      note: `These paths and volumes are overwritten with fresh copies from ${hostSource} and ${sourceRoot}. Other files in the worktrees are left alone.`,
      action: 'Reset',
    }
    if (!await requestConfirmation(request, confirm))
      return false
  }
  await withLocks([
    worktreeLock(store, name),
    worktreeLock(hostStore, state.host.name),
    sourceLock(hostStore, host.sourceProject, state.host.name),
  ], async () => {
    await checkUnchanged(attached, state)
    await checkUnchanged(hostStore, host)
    if (host.status === 'removing' || state.status === 'removing')
      throw new WtError('not_ready', `Removal of ${name} is incomplete. Retry wt rm ${name}.`)
    await attached.save({ ...state, status: 'resetting' })
    try {
      if (config.copy.length > 0)
        await runStep(progress, `Refreshing configured files in ${state.mountPath}`, async () => copyConfiguredPaths(sourceRoot, state.path, config.copy))
      await resetLocked({ ...host, sourceWorktreePath: hostSource }, hostStore, hostConfig, state.host.repositoryRoot, {
        progress,
        nested: environment => [
          attachedLayer(config, state, environment),
        ],
      })
      const { error: _error, ...ready } = state
      await attached.save({ ...ready, status: 'ready' })
    }
    catch (error) {
      await attached.save({ ...state, status: 'failed', error: (error as Error).message })
      throw error
    }
  })
  return true
}

/** The host environment of an attached worktree, or undefined when it was never created. */
export async function attachedHost(state: AttachedState): Promise<EnvironmentState | undefined> {
  return (await hostOf(state)).host
}
