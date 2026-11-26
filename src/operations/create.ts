import type { WtConfig } from '../config/schema.js'
import type { EnvironmentState } from '../state/store.js'
import type { ProgressReporter } from './progress.js'
import { access, lstat, mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { configPath, loadConfig } from '../config/load.js'
import { cloneNamedVolumes, composeFilesForWorktree, discoverComposeSource, overridePath, prepareVolumeCopy, repositoryIdentifier, resolveSourceVolumes, worktreeResourceName, writeVolumeOverride } from '../docker/compose.js'
import { git, refExists, repositoryInfo, resolveExistingBranch, resolveWorktreeDirectory } from '../git/repository.js'
import { StateStore } from '../state/store.js'
import { copyConfiguredPaths } from './copy-paths.js'
import { startWithHooks, validateSourceHooks, validateWorktreeHooks } from './hooks.js'
import { checkInterrupted, withoutOperationSignal } from './process.js'
import { runStep } from './progress.js'

export interface CreateOptions { branch?: string, from?: string }
const namePattern = /^\w[\w.-]*(?:\/\w[\w.-]*)*$/

export function validateCreateInput(name: string, options: CreateOptions): void {
  if (!namePattern.test(name))
    throw new Error('Name must be a slash-separated path of letters, digits, dots, underscores, or hyphens.')
  if (name.split('/').some(segment => segment.includes('..') || segment.endsWith('.') || segment.endsWith('.lock')))
    throw new Error('Name segments must not contain .. or end with . or .lock.')
  if (options.branch !== undefined && options.from !== undefined)
    throw new Error('--branch and --from cannot be used together.')
}

export async function createEnvironment(name: string, options: CreateOptions, cwd: string, progress?: ProgressReporter) {
  validateCreateInput(name, options)
  const { root, gitCommonDir, repositoryRoot } = await runStep(progress, 'Locating Git repository', async () => repositoryInfo(cwd))
  const store = new StateStore(gitCommonDir)
  const unlock = await store.lock('repository')
  try {
    return await createLocked(name, options, { root, gitCommonDir, repositoryRoot }, store, progress)
  }
  finally { await unlock() }
}

async function createLocked(name: string, options: CreateOptions, { root, gitCommonDir, repositoryRoot }: Awaited<ReturnType<typeof repositoryInfo>>, store: StateStore, progress?: ProgressReporter) {
  const configurationPath = (await configPath(root, repositoryRoot)) ?? null
  const config = await runStep(progress, configurationPath !== null
    ? `Loading ${configurationPath}`
    : 'No .wt.yml found, using defaults', async () => loadConfig(root, configurationPath))
  const source = await runStep(progress, 'Inspecting running Docker Compose project', async () => discoverComposeSource(root))
  const worktreesDir = resolveWorktreeDirectory(config.worktrees.directory, repositoryRoot)
  const resourceName = worktreeResourceName(name)
  if (!resourceName)
    throw new Error('Worktree name must contain a letter, digit, or underscore.')
  const directory = await canonicalDirectory(worktreesDir)
  const target = resolve(directory, resourceName)
  const repoId = repositoryIdentifier(gitCommonDir, repositoryRoot)
  const projectName = `wt-${repoId}-${resourceName}`
  await validateTarget(gitCommonDir, target, name, projectName, await store.list())
  for (const path of config.copy) await access(resolve(root, path))
  await validateSourceHooks(config.hooks, root)
  const { branch, revision, args: add } = await worktreeAdd(name, options, root, target, progress)
  await validateHookRevision(config, root, revision)
  const sources = await resolveSourceVolumes(source.project, root, source.files, source.sourceVolumes)
  const image = Object.keys(sources).length
    ? await prepareVolumeCopy(root)
    : ''
  await mkdir(directory, { recursive: true })
  const state: EnvironmentState = {
    schemaVersion: 1,
    repositoryId: repoId,
    repositoryRoot,
    name,
    path: target,
    branch,
    sourceWorktreePath: root,
    sourceProject: source.project,
    configurationPath,
    composeFiles: source.files,
    overridePath: overridePath(gitCommonDir, name),
    projectName,
    volumes: {},
    status: 'creating',
  }
  let worktreeMade = false
  try {
    await runStep(progress, `Creating Git worktree ${name}`, async () => git(add, root))
    worktreeMade = true
    await store.save(state)
    if (config.copy.length > 0)
      await runStep(progress, 'Copying configured files', async () => copyConfiguredPaths(root, target, config.copy))
    const targetComposeFiles = await composeFilesForWorktree(source.files, source.workingDir, target)
    await validateWorktreeHooks(config.hooks, target)
    state.volumes = await runStep(progress, 'Cloning named Docker volumes (live writes may cause inconsistent data)', async () => cloneNamedVolumes(sources, state, root, image, async (_volume, volumes) => {
      state.volumes = volumes
      await store.save(state)
    }))
    await writeVolumeOverride(state.overridePath, state.volumes)
    await startWithHooks(config.hooks, {
      ...state,
      targetComposeFiles,
      sourceComposeFiles: [
        ...source.files,
        ...(source.sourceOverride !== undefined
          ? [source.sourceOverride]
          : []),
      ],
    }, progress)
    await store.save({ ...state, status: 'ready' })
    return { path: target, projectName }
  }
  catch (error) {
    if (!worktreeMade) {
      const registered = await withoutOperationSignal(async () => git([
        'worktree',
        'list',
        '--porcelain',
        '-z',
      ], root)).catch(() => '')
      worktreeMade = registered.split('\0').includes(`worktree ${target}`)
    }
    if (worktreeMade) {
      await store.save({ ...state, status: 'failed', error: (error as Error).message })
      throw new Error(`${(error as Error).message}\nRun wt reset ${name} to retry setup or wt rm ${name} to discard the worktree.`, { cause: error })
    }
    throw error
  }
}

async function validateTarget(gitCommonDir: string, target: string, name: string, projectName: string, existingStates: EnvironmentState[]) {
  const gitRelative = relative(gitCommonDir, target)
  if ((!isAbsolute(gitRelative) && gitRelative !== '..' && !gitRelative.startsWith(`..${sep}`)) || target.split(sep).some(part => part.toLowerCase() === '.git'))
    throw new Error(`Target is inside a Git directory: ${target}`)
  if (existingStates.some(item => item.name.toLowerCase() === name.toLowerCase()))
    throw new Error(`Worktree ${name} is already managed.`)
  for (const item of existingStates) {
    const path = await realpath(item.path).catch(() => resolve(item.path))
    if (path === target || item.projectName === projectName)
      throw new Error(`Worktree ${name} collides with managed worktree ${item.name}.`)
    if (target.startsWith(`${path}${sep}`))
      throw new Error(`Target is inside managed worktree ${item.name}.`)
  }
  try {
    await lstat(target)
    throw new Error(`Target already exists: ${target}`)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }
}

async function worktreeAdd(name: string, options: CreateOptions, root: string, target: string, progress?: ProgressReporter) {
  const existingWorktrees = await git([
    'worktree',
    'list',
    '--porcelain',
    '-z',
  ], root)
  if (existingWorktrees.split('\0').includes(`worktree ${target}`))
    throw new Error(`A Git worktree already exists at ${target}.`)
  const existing = options.branch === undefined
    ? undefined
    : await runStep(progress, `Resolving branch ${options.branch}`, async () => resolveExistingBranch(options.branch as string, root))
  const branch = existing?.branch ?? name
  if (existing === undefined && await refExists(`refs/heads/${branch}`, root))
    throw new Error(`Branch ${branch} already exists; use --branch ${branch}.`)
  const startPoint = existing === undefined
    ? await git([
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${options.from ?? 'HEAD'}^{commit}`,
      ], root)
    : existing.track
  const add = ['worktree', 'add']
  if (startPoint !== undefined) {
    if (existing !== undefined)
      add.push('--track')
    add.push('-b', branch)
  }
  add.push('--', target, startPoint ?? branch)
  return { branch, revision: startPoint ?? `refs/heads/${branch}`, args: add }
}

async function validateHookRevision(config: WtConfig, root: string, revision: string) {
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
