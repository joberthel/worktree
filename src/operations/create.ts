import type { ProgressReporter } from './progress.js'
import { access, mkdir } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import process from 'node:process'
import { loadConfig } from '../config/load.js'
import { cloneNamedVolumes, composeArgs, composeFilesForWorktree, discoverComposeSource, overridePath, repositoryIdentifier, worktreeResourceName, writeVolumeOverride } from '../docker/compose.js'
import { git, repositoryInfo, resolveWorktreeDirectory } from '../git/repository.js'
import { StateStore } from '../state/store.js'
import { copyConfiguredPaths } from './copy-paths.js'
import { runHook, validateHook } from './hooks.js'
import { run } from './process.js'
import { hookLabel, outputReporter, runStep } from './progress.js'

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
  const config = await runStep(progress, 'Loading .wt.yml configuration', async () => loadConfig(root))
  const source = await runStep(progress, 'Inspecting running Docker Compose project', async () => discoverComposeSource(root))
  const worktreesDir = resolveWorktreeDirectory(config.worktrees.directory, repositoryRoot)
  const target = resolve(worktreesDir, worktreeResourceName(name))
  const repoId = repositoryIdentifier(repositoryRoot)
  const projectName = `wt-${repoId}-${worktreeResourceName(name)}`
  const override = overridePath(gitCommonDir, name)
  const store = new StateStore(gitCommonDir)
  const existingStates = await store.list()
  if (existingStates.some(item => item.name === name))
    throw new Error(`Worktree ${name} is already managed.`)
  const pathCollision = existingStates.find(item => resolve(item.path) === target)
  if (pathCollision)
    throw new Error(`Worktree ${name} would use the same directory as managed worktree ${pathCollision.name}.`)
  const parentWorktree = existingStates.find(item => target.startsWith(`${resolve(item.path)}${sep}`))
  if (parentWorktree)
    throw new Error(`Target is inside managed worktree ${parentWorktree.name}.`)
  await mkdir(dirname(target), { recursive: true })
  try {
    await access(target)
    throw new Error(`Target already exists: ${target}`)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }
  for (const path of config.copy) await access(resolve(root, path))
  const branch = options.branch ?? name
  const existingWorktrees = await git(['worktree', 'list', '--porcelain'], root)
  if (existingWorktrees.split('\n').some(line => line.startsWith(`worktree ${target}`)))
    throw new Error(`A Git worktree already exists at ${target}.`)
  if (options.branch !== undefined) {
    await git([
      'show-ref',
      '--verify',
      '--quiet',
      `refs/heads/${branch}`,
    ], root)
  }
  else {
    const branches = await git(['branch', '--list', '--format=%(refname:short)'], root)
    if (branches.split('\n').includes(branch))
      throw new Error(`Branch ${branch} already exists; use --branch ${branch}.`)
  }
  const unlock = await store.lock(name)
  const state = {
    schemaVersion: 1 as const,
    repositoryId: repoId,
    name,
    path: target,
    branch,
    sourceWorktreePath: root,
    sourceProject: source.project,
    composeFiles: source.files,
    overridePath: override,
    projectName,
    volumes: {} as Record<string, string>,
    status: 'creating' as const,
  }
  let worktreeMade = false
  try {
    await runStep(progress, `Creating Git worktree ${name}`, async () => run('git', options.branch !== undefined
      ? ['worktree', 'add', target, branch]
      : [
          'worktree',
          'add',
          '-b',
          branch,
          target,
          options.from ?? 'HEAD',
        ], root))
    worktreeMade = true
    await store.save(state)
    if (config.copy.length > 0)
      await runStep(progress, 'Copying configured files', async () => copyConfiguredPaths(root, target, config.copy, true))
    else
      await copyConfiguredPaths(root, target, config.copy, true)
    const targetComposeFiles = await composeFilesForWorktree(source.files, source.workingDir, target)
    for (const hook of [config.hooks.before_start, config.hooks.after_start]) {
      if (hook !== undefined)
        await validateHook(hook, target)
    }
    state.volumes = await runStep(progress, 'Cloning named Docker volumes (live writes may cause inconsistent data)', async () => cloneNamedVolumes(source.project, repoId, name, root, source.files, {
      ...(source.sourceVolumes === undefined
        ? {}
        : { sourceVolumes: source.sourceVolumes }),
      onVolume: async (volumes) => {
        state.volumes = volumes
        await store.save(state)
      },
    }))
    await mkdir(resolve(gitCommonDir, 'wt'), { recursive: true })
    await writeVolumeOverride(override, state.volumes)
    await run('chmod', ['600', override], root)
    if (config.hooks.before_start !== undefined) {
      const hook = config.hooks.before_start
      const label = hookLabel('before_start', hook)
      await runStep(progress, label, async () => runHook(hook, target, hookEnv(state), outputReporter(progress, label)))
    }
    const composeLabel = 'Starting Docker Compose services'
    await runStep(progress, composeLabel, async () => run('docker', composeArgs(targetComposeFiles, override, projectName, target, ['up', '-d']), target, { ...process.env, COMPOSE_PROJECT_NAME: projectName }, progress === undefined, outputReporter(progress, composeLabel)))
    if (config.hooks.after_start !== undefined) {
      const hook = config.hooks.after_start
      const label = hookLabel('after_start', hook)
      await runStep(progress, label, async () => runHook(hook, target, hookEnv(state), outputReporter(progress, label)))
    }
    await store.save({ ...state, status: 'ready' })
    return { path: target, projectName }
  }
  catch (error) {
    if (worktreeMade)
      await store.save({ ...state, status: 'failed', error: (error as Error).message })
    throw error
  }
  finally { await unlock() }
}

function hookEnv(state: { name: string, path: string, projectName: string, sourceWorktreePath: string }) {
  return {
    ...process.env,
    WORKTREE_NAME: worktreeResourceName(state.name),
    WORKTREE_PATH: state.path,
    COMPOSE_PROJECT_NAME: state.projectName,
    SOURCE_WORKTREE_PATH: state.sourceWorktreePath,
  }
}
