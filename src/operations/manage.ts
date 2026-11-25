import type { ConfirmationHandler, ConfirmationRequest } from './confirmation.js'
import type { ProgressReporter } from './progress.js'
import { access, mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import process from 'node:process'
import { loadConfig } from '../config/load.js'
import { cloneNamedVolumes, composeArgs, composeFilesForWorktree, docker, writeVolumeOverride } from '../docker/compose.js'
import { git, repositoryInfo } from '../git/repository.js'
import { StateStore } from '../state/store.js'
import { formatConfirmation } from './confirmation.js'
import { copyConfiguredPaths } from './copy-paths.js'
import { runCreateHooks, validateHook, validateSourceHooks } from './hooks.js'
import { run } from './process.js'
import { outputReporter, runStep } from './progress.js'

export type TerminalHandoff = () => Promise<void>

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

export async function listEnvironments(cwd: string) {
  const { store } = await context(cwd)
  const states = await store.list()
  return Promise.all(states.map(async (state) => {
    const output = await docker([
      'ps',
      '-a',
      '--filter',
      `label=com.docker.compose.project=${state.projectName}`,
      '--format',
      '{{.State}}',
    ], cwd).catch(() => '')
    return {
      ...state,
      dockerStatus: !output
        ? 'missing'
        : output.split('\n').every(s => s === 'running')
          ? 'running'
          : 'stopped',
    }
  }))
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
  ], cwd).catch(() => '')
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
  const { state } = await managed(name, cwd)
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
  return runStep(progress, labels[action], async () => run('docker', composeArgs(files, state.overridePath, state.projectName, state.path, command), state.path, { ...process.env, COMPOSE_PROJECT_NAME: state.projectName }, action === 'docker'))
}

export async function removeEnvironment(name: string, cwd: string, force = false, confirm?: ConfirmationHandler, handoff?: TerminalHandoff, progress?: ProgressReporter) {
  const { store, state } = await managed(name, cwd)
  const here = await realpath(cwd)
  const target = await realpath(state.path).catch(() => resolve(state.path))
  const rel = relative(target, here)
  if (!rel.startsWith('..') && !isAbsolute(rel))
    throw new Error(`Current directory is inside ${target}; change directory before removing it.`)
  if (!force && !process.stdin.isTTY)
    throw new Error('wt rm requires an interactive terminal or --force.')
  if (!force) {
    const request = {
      title: `Remove worktree ${name}?`,
      details: [
        { label: 'Directory', value: target },
        { label: 'Compose project', value: state.projectName },
        { label: 'Volumes', value: Object.values(state.volumes).join(', ') || 'none' },
      ],
      note: `Uncommitted changes in the worktree and all data in its volumes will be lost. The branch ${state.branch} is kept.`,
      action: 'Remove',
    }
    if (!await requestConfirmation(request, confirm))
      return false
  }
  await handoff?.()
  const unlock = await store.lock(name)
  try {
    try {
      await access(state.overridePath)
      const files = await composeFilesForWorktree(state.composeFiles, state.sourceWorktreePath, state.path)
      await runStep(progress, 'Stopping and removing Compose containers', async () => run('docker', composeArgs(files, state.overridePath, state.projectName, state.path, ['down']), cwd, process.env))
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw error
    }
    await runStep(progress, 'Removing cloned Docker volumes', async () => {
      for (const volume of Object.values(state.volumes))
        await removeOwnedVolume(volume, state.repositoryId, name, cwd)
    })
    const registeredWorktrees = await git(['worktree', 'list', '--porcelain'], cwd)
    if (registeredWorktrees.split('\n').includes(`worktree ${target}`)) {
      await runStep(progress, 'Removing Git worktree', async () => run('git', [
        'worktree',
        'remove',
        '--force',
        state.path,
      ], cwd))
    }
    const { unlink } = await import('node:fs/promises')
    await unlink(`${state.overridePath}`).catch(() => undefined)
    await store.remove(name)
    return true
  }
  finally { await unlock() }
}

export async function resetEnvironment(name: string, cwd: string, force = false, confirm?: ConfirmationHandler, handoff?: TerminalHandoff, progress?: ProgressReporter) {
  const { store, state } = await managed(name, cwd)
  const sourceRoot = await realpath(state.sourceWorktreePath)
  const config = await loadConfig(sourceRoot)
  for (const path of config.copy) await access(resolve(sourceRoot, path))
  for (const hook of [config.hooks.worktree?.before_create, config.hooks.worktree?.after_create]) {
    if (hook !== undefined) {
      const hookPath = typeof hook === 'string'
        ? hook
        : undefined
      const copiedByReset = hookPath !== undefined && config.copy.some(path => hookPath === path || hookPath.startsWith(`${path}/`))
      await validateHook(hook, copiedByReset ? sourceRoot : state.path)
    }
  }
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
  await handoff?.()
  const unlock = await store.lock(name)
  try {
    await store.save({ ...state, status: 'resetting' })
    const filesBeforeReset = await composeFilesForWorktree(state.composeFiles, sourceRoot, state.path)
    await runStep(progress, 'Stopping Docker Compose services', async () => run('docker', composeArgs(filesBeforeReset, state.overridePath, state.projectName, state.path, ['down']), state.path, process.env))
    if (config.copy.length > 0)
      await runStep(progress, 'Refreshing configured files', async () => copyConfiguredPaths(sourceRoot, state.path, config.copy, true))
    else
      await copyConfiguredPaths(sourceRoot, state.path, config.copy, true)
    for (const hook of [config.hooks.worktree?.before_create, config.hooks.worktree?.after_create]) {
      if (hook !== undefined)
        await validateHook(hook, state.path)
    }
    await runStep(progress, 'Removing old cloned Docker volumes', async () => {
      for (const volume of Object.values(state.volumes))
        await removeOwnedVolume(volume, state.repositoryId, name, cwd)
    })
    const volumes = await runStep(progress, 'Cloning fresh Docker volumes', async () => cloneNamedVolumes(state.sourceProject, state.repositoryId, name, sourceRoot, state.composeFiles, {
      onVolume: async (currentVolumes) => {
        await store.save({ ...state, volumes: currentVolumes, status: 'resetting' })
      },
    }))
    await mkdir(resolve(state.overridePath, '..'), { recursive: true })
    await writeVolumeOverride(state.overridePath, volumes)
    await run('chmod', ['600', state.overridePath], cwd)
    const targetComposeFiles = await composeFilesForWorktree(state.composeFiles, sourceRoot, state.path)
    const hookEnvironment = { ...state, sourceWorktreePath: sourceRoot }
    await runCreateHooks('before_create', config.hooks, hookEnvironment, progress)
    const composeLabel = 'Starting Docker Compose services'
    await runStep(progress, composeLabel, async () => run('docker', composeArgs(targetComposeFiles, state.overridePath, state.projectName, state.path, ['up', '-d']), state.path, { ...process.env, COMPOSE_PROJECT_NAME: state.projectName }, progress === undefined, outputReporter(progress, composeLabel)))
    await runCreateHooks('after_create', config.hooks, hookEnvironment, progress)
    await store.save({ ...state, volumes, status: 'ready' })
    return true
  }
  catch (error) {
    await store.save({ ...state, status: 'failed', error: (error as Error).message })
    throw error
  }
  finally { await unlock() }
}

async function requestConfirmation(request: ConfirmationRequest, confirm?: ConfirmationHandler) {
  if (confirm)
    return confirm(request)
  process.stderr.write(formatConfirmation(request))
  const answer = await new Promise<string>(resolveAnswer => process.stdin.once('data', data => resolveAnswer(String(data).trim())))
  return /^y(?:es)?$/i.test(answer)
}
