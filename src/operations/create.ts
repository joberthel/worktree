import type { WtConfig } from '../config/schema.js'
import type { ComposeSource } from '../docker/compose.js'
import type { EnvironmentState } from '../state/store.js'
import type { HookEnvironment, HookLayer } from './hooks.js'
import type { ProgressReporter } from './progress.js'
import { access, lstat, mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { configPath, loadConfig } from '../config/load.js'
import { cloneNamedVolumes, composeFilesForWorktree, discoverComposeSource, overridePath, prepareVolumeCopy, repositoryIdentifier, resolveSourceVolumes, worktreeResourceName, writeVolumeOverride } from '../docker/compose.js'
import { UsageError, WtError } from '../errors.js'
import { git, refExists, repositoryInfo, resolveExistingBranch, resolveWorktreeDirectory } from '../git/repository.js'
import { StateStore } from '../state/store.js'
import { copyConfiguredPaths } from './copy-paths.js'
import { runCreateHook, startWithHooks, validateSourceHooks, validateWorktreeHooks } from './hooks.js'
import { sourceLock, withLocks, worktreeLock } from './locks.js'
import { checkInterrupted, withoutOperationSignal } from './process.js'
import { cloneLabel, runStep } from './progress.js'

export interface CreateOptions { branch?: string, from?: string }

/**
 * A checkout of another repository that is nested in the environment while
 * it is created, such as a plugin inside a Shopware checkout.
 */
export interface NestedCheckout {
  /** Name to pass to wt reset or wt rm when setup fails. */
  retryName: string
  /** Records the nested checkout once the environment's directory is known, before anything is created. */
  planned: (target: string) => Promise<NonNullable<EnvironmentState['attachment']>>
  /**
   * Runs the nested checkout's source before hook and checks its copied
   * paths, after the environment's own source before hook and before
   * anything is created.
   */
  beforeCreate: (environment: HookEnvironment) => Promise<void>
  /** Adds the nested checkout after the environment's worktree and copied files exist. */
  checkedOut: (target: string) => Promise<void>
  /** Hook layers that run after the environment's own hooks. */
  layers: (environment: HookEnvironment) => HookLayer[]
}

type RepositoryInfo = Awaited<ReturnType<typeof repositoryInfo>>

export interface CreateSettings {
  config: WtConfig
  configurationPath: string | null
  nested?: NestedCheckout
  progress?: ProgressReporter
}
const namePattern = /^\w[\w.-]*(?:\/\w[\w.-]*)*$/

export function validateCreateInput(name: string, options: CreateOptions): void {
  if (!namePattern.test(name))
    throw new WtError('invalid_name', 'Name must be a slash-separated path of letters, digits, dots, underscores, or hyphens.')
  if (name.split('/').some(segment => segment.includes('..') || segment.endsWith('.') || segment.endsWith('.lock')))
    throw new WtError('invalid_name', 'Name segments must not contain .. or end with . or .lock.')
  if (options.branch !== undefined && options.from !== undefined)
    throw new UsageError('--branch and --from cannot be used together.')
}

export async function createEnvironment(name: string, options: CreateOptions, cwd: string, progress?: ProgressReporter) {
  return withCreateContext(name, options, cwd, progress, async (repository, store, loaded) => createManagedEnvironment(name, options, repository, store, { ...loaded, progress }))
}

/**
 * Validates the input, locates the repository that contains `cwd`, loads its
 * configuration, and runs `create` with them.
 */
export async function withCreateContext<T>(
  name: string,
  options: CreateOptions,
  cwd: string,
  progress: ProgressReporter | undefined,
  create: (repository: RepositoryInfo, store: StateStore, loaded: Awaited<ReturnType<typeof loadCreateConfig>>) => Promise<T>,
) {
  validateCreateInput(name, options)
  const repository = await runStep(progress, 'Locating Git repository', async () => repositoryInfo(cwd))
  return create(repository, new StateStore(repository.gitCommonDir), await loadCreateConfig(repository, progress))
}

export async function loadCreateConfig({ root, repositoryRoot }: RepositoryInfo, progress?: ProgressReporter) {
  const configurationPath = (await configPath(root, repositoryRoot)) ?? null
  const config = await runStep(progress, configurationPath !== null
    ? `Loading ${configurationPath}`
    : 'No .wt.yml found, using defaults', async () => loadConfig(root, configurationPath))
  return { config, configurationPath }
}

/**
 * Creates the worktree and its Docker environment. It locks the new worktree
 * and a managed source worktree for the whole setup, and the repository only
 * while it checks the target and registers the worktree, so commands on other
 * worktrees can run meanwhile. A detached environment checks out
 * `options.from` without creating a branch. The source before hooks run
 * before anything is created, so they can prepare the source checkout, the
 * files it copies, and the volumes it clones. A nested checkout is added
 * inside it before its worktree hooks run.
 */
export async function createManagedEnvironment(
  name: string,
  options: CreateOptions & { detach?: boolean },
  repository: RepositoryInfo,
  store: StateStore,
  settings: CreateSettings,
) {
  const { root } = repository
  const source = await runStep(settings.progress, 'Inspecting running Docker Compose project', async () => discoverComposeSource(root))
  return withLocks([
    worktreeLock(store, name),
    sourceLock(store, source.project, name),
  ], async () => createLocked(name, options, repository, store, { ...settings, source }))
}

async function createLocked(
  name: string,
  options: CreateOptions & { detach?: boolean },
  { root, gitCommonDir, repositoryRoot }: RepositoryInfo,
  store: StateStore,
  settings: CreateSettings & { source: ComposeSource },
) {
  const { config, configurationPath, nested, progress, source } = settings
  const wanted = await planTarget(name, config, { root, gitCommonDir, repositoryRoot })
  const { directory, target, repoId, projectName } = wanted
  await validateSourceHooks(config.hooks, root)
  const { sources, image } = await prepareSourceVolumes(source, root)
  await validateTarget(store, wanted)
  const plan = await planCheckout(name, options, root, progress)
  await validateHookRevision(config, root, plan.revision)
  const planned: EnvironmentState = {
    schemaVersion: 1,
    repositoryId: repoId,
    repositoryRoot,
    name,
    path: target,
    branch: plan.branch,
    sourceWorktreePath: root,
    sourceProject: source.project,
    configurationPath,
    composeFiles: source.files,
    overridePath: overridePath(gitCommonDir, name),
    projectName,
    volumes: {},
    attachment: await nested?.planned(target),
    status: 'creating',
  }
  await runSourceBeforeHooks(planned, plan.revision, settings)
  let state: EnvironmentState | undefined
  let worktreeMade = false
  try {
    const created = await store.withRepositoryLock(async () => {
      await validateTarget(store, wanted)
      const { branch, revision, args } = await planCheckout(name, options, root)
      await validateHookRevision(config, root, revision)
      await mkdir(directory, { recursive: true })
      state = Object.assign(planned, { branch })
      await runStep(progress, `Creating Git worktree ${name}`, async () => git(args(target), root))
      worktreeMade = true
      await store.save(planned)
      return planned
    })
    if (config.copy.length > 0)
      await runStep(progress, 'Copying configured files', async () => copyConfiguredPaths(root, target, config.copy))
    await nested?.checkedOut(target)
    await validateWorktreeHooks(config.hooks, target)
    const { pause_source: pauseSource } = config.volumes
    created.volumes = await runStep(progress, cloneLabel('Cloning named Docker volumes', pauseSource), async () => cloneNamedVolumes(sources, created, root, { image, pauseSource }, async (_volume, volumes) => {
      created.volumes = volumes
      await store.save(created)
    }))
    await writeVolumeOverride(created.overridePath, created.volumes)
    const environment = {
      ...created,
      targetComposeFiles: await composeFilesForWorktree(source.files, source.workingDir, target),
      sourceComposeFiles: sourceComposeFiles(source),
    }
    await startWithHooks(config.hooks, environment, progress, nested?.layers(environment))
    await store.save({ ...created, status: 'ready' })
    return { path: target, projectName }
  }
  catch (error) {
    if (state !== undefined && (worktreeMade || await isRegistered(target, root))) {
      await store.save({ ...state, status: 'failed', error: (error as Error).message })
      const retry = nested?.retryName ?? name
      throw new WtError('setup_failed', `${(error as Error).message}\nRun wt reset ${retry} to retry setup or wt rm ${retry} to discard the worktree.`, { cause: error })
    }
    throw error
  }
}

/**
 * Runs the source before hooks of the environment and of a nested checkout
 * before anything is created, then checks the copied paths, which the hooks
 * may have written. Their variables describe the planned worktree, with the
 * Compose files it will have once its revision is checked out and its paths
 * copied.
 */
async function runSourceBeforeHooks(planned: EnvironmentState, revision: string, { config, nested, progress, source }: CreateSettings & { source: ComposeSource }) {
  const { path: target, sourceWorktreePath: root } = planned
  const present = async (file: string) => config.copy.some(entry => isWithin(resolve(target, entry), resolve(target, file)))
    || existsInRevision(root, revision, file)
  const environment = {
    ...planned,
    targetComposeFiles: await composeFilesForWorktree(source.files, source.workingDir, target, present),
    sourceComposeFiles: sourceComposeFiles(source),
  }
  await runCreateHook('source', 'before_create', { hooks: config.hooks, environment }, progress)
  await nested?.beforeCreate(environment)
  for (const path of config.copy) await access(resolve(root, path))
}

async function prepareSourceVolumes(source: ComposeSource, root: string) {
  const sources = await resolveSourceVolumes(source.project, root, source.files, source.sourceVolumes)
  const image = Object.keys(sources).length
    ? await prepareVolumeCopy(root)
    : ''
  return { sources, image }
}

function isWithin(parent: string, path: string) {
  const segment = relative(parent, path)
  return segment !== '..' && !segment.startsWith(`..${sep}`)
}

async function existsInRevision(root: string, revision: string, file: string) {
  try {
    await git(['cat-file', '-e', `${revision}:${file}`], root)
    return true
  }
  catch {
    return false
  }
}

/** Compose files of the source project, with the override of a managed source worktree. */
function sourceComposeFiles(source: ComposeSource) {
  return source.sourceOverride === undefined
    ? source.files
    : [
        ...source.files,
        source.sourceOverride,
      ]
}

/** Plans the target directory and Compose project of a new worktree. */
async function planTarget(name: string, config: WtConfig, { root, gitCommonDir, repositoryRoot }: RepositoryInfo) {
  const resourceName = worktreeResourceName(name)
  if (!resourceName)
    throw new WtError('invalid_name', 'Worktree name must contain a letter, digit, or underscore.')
  const directory = await canonicalDirectory(resolveWorktreeDirectory(config.worktrees.directory, repositoryRoot))
  const repoId = repositoryIdentifier(gitCommonDir, repositoryRoot)
  return {
    name,
    root,
    gitCommonDir,
    directory,
    target: resolve(directory, resourceName),
    repoId,
    projectName: `wt-${repoId}-${resourceName}`,
  }
}

async function isRegistered(target: string, root: string) {
  const registered = await withoutOperationSignal(async () => git([
    'worktree',
    'list',
    '--porcelain',
    '-z',
  ], root)).catch(() => '')
  return registered.split('\0').includes(`worktree ${target}`)
}

/** Checks that the target is free: not managed, not on disk, and not a Git worktree. */
async function validateTarget(store: StateStore, { gitCommonDir, root, target, name, projectName }: { gitCommonDir: string, root: string, target: string, name: string, projectName: string }) {
  const existingStates = await store.list()
  const gitRelative = relative(gitCommonDir, target)
  if ((!isAbsolute(gitRelative) && gitRelative !== '..' && !gitRelative.startsWith(`..${sep}`)) || target.split(sep).some(part => part.toLowerCase() === '.git'))
    throw new Error(`Target is inside a Git directory: ${target}`)
  if (existingStates.some(item => item.name.toLowerCase() === name.toLowerCase()))
    throw new WtError('already_exists', `Worktree ${name} is already managed.`)
  for (const item of existingStates) {
    const path = await realpath(item.path).catch(() => resolve(item.path))
    if (path === target || item.projectName === projectName)
      throw new WtError('already_exists', `Worktree ${name} collides with managed worktree ${item.name}.`)
    if (target.startsWith(`${path}${sep}`))
      throw new Error(`Target is inside managed worktree ${item.name}.`)
  }
  try {
    await lstat(target)
    throw new WtError('already_exists', `Target already exists: ${target}`)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }
  const existingWorktrees = await git([
    'worktree',
    'list',
    '--porcelain',
    '-z',
  ], root)
  if (existingWorktrees.split('\0').includes(`worktree ${target}`))
    throw new WtError('already_exists', `A Git worktree already exists at ${target}.`)
}

/**
 * Resolves the branch and start point of a new worktree and checks that the
 * branch can be created. Returns the `git worktree add` arguments for a target
 * directory. A detached checkout uses `--from` or HEAD and creates no branch.
 */
export async function planCheckout(name: string, options: CreateOptions & { detach?: boolean }, root: string, progress?: ProgressReporter) {
  if (options.detach === true) {
    const commit = await git([
      'rev-parse',
      '--verify',
      '--end-of-options',
      `${options.from ?? 'HEAD'}^{commit}`,
    ], root)
    return {
      branch: '',
      revision: commit,
      args: (target: string) => [
        'worktree',
        'add',
        '--detach',
        '--',
        target,
        commit,
      ],
    }
  }
  const existing = options.branch === undefined
    ? undefined
    : await runStep(progress, `Resolving branch ${options.branch}`, async () => resolveExistingBranch(options.branch as string, root))
  const branch = existing?.branch ?? name
  if (existing === undefined && await refExists(`refs/heads/${branch}`, root))
    throw new WtError('branch_exists', `Branch ${branch} already exists; use --branch ${branch}.`)
  const startPoint = existing === undefined
    ? await git([
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${options.from ?? 'HEAD'}^{commit}`,
      ], root)
    : existing.track
  const args = (target: string) => {
    const add = ['worktree', 'add']
    if (startPoint !== undefined) {
      if (existing !== undefined)
        add.push('--track')
      add.push('-b', branch)
    }
    add.push('--', target, startPoint ?? branch)
    return add
  }
  return { branch, revision: startPoint ?? `refs/heads/${branch}`, args }
}

export async function validateHookRevision(config: WtConfig, root: string, revision: string) {
  for (const phase of ['before_create', 'after_create'] as const) {
    const hook = config.hooks.worktree?.[phase]
    if (typeof hook === 'string' && !config.copy.some(path => hook === path || hook.startsWith(`${path}/`))) {
      try {
        await git(['cat-file', '-e', `${revision}:${hook}`], root)
      }
      catch (error) {
        checkInterrupted()
        throw new Error(`hooks.worktree.${phase}: ${hook} is missing in the selected Git revision. Commit the executable script or include it in copy.`, { cause: error })
      }
    }
  }
}

async function canonicalDirectory(path: string): Promise<string> {
  try {
    return await realpath(path)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
    return resolve(await canonicalDirectory(resolve(path, '..')), relative(resolve(path, '..'), path))
  }
}
