import type { AttachedState } from '../state/store.js'
import type { AttachedTarget } from './attached.js'
import type { ConfirmationHandler } from './confirmation.js'
import type { CreateOptions } from './create.js'
import type { ProgressReporter } from './progress.js'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { projectUrls } from '../docker/orbstack.js'
import { WtError } from '../errors.js'
import { repositoryInfo } from '../git/repository.js'
import { AttachedStore, StateStore } from '../state/store.js'
import { attachedHost, createAttached, removeAttached, resetAttached } from './attached.js'
import { createManagedEnvironment, withCreateContext } from './create.js'
import * as manage from './manage.js'

export { inspectMainCheckout } from './main-checkout.js'
export { unlockEnvironment } from './unlock.js'

/*
 * Entry points of the CLI. A name refers to an environment of the current
 * repository or to a worktree attached to an environment of a host
 * repository. Attached worktrees are routed to their host environment.
 */

export async function createEnvironment(name: string, options: CreateOptions, cwd: string, progress?: ProgressReporter) {
  return withCreateContext(name, options, cwd, progress, async (repository, store, loaded) => loaded.config.host === undefined
    ? createManagedEnvironment(name, options, repository, store, { ...loaded, progress })
    : createAttached(name, options, { repository, ...loaded }, progress))
}

async function findAttached(name: string, cwd: string): Promise<AttachedTarget | undefined> {
  const { gitCommonDir } = await repositoryInfo(cwd)
  const attached = new AttachedStore(gitCommonDir)
  const state = await attached.find(name)
  return state && {
    state,
    attached,
    store: new StateStore(gitCommonDir),
  }
}

export async function resolveEnvironmentName(name: string | undefined, cwd: string) {
  if (name !== undefined)
    return name
  const { root, gitCommonDir } = await repositoryInfo(cwd)
  const here = await realpath(root)
  for (const state of await new AttachedStore(gitCommonDir).list()) {
    if (await realpath(state.path).catch(() => resolve(state.path)) === here)
      return state.name
  }
  return manage.resolveEnvironmentName(undefined, cwd)
}

export async function listEnvironments(cwd: string) {
  const [rows, url] = await Promise.all([
    listedEnvironments(cwd),
    projectUrls(cwd),
  ])
  return Promise.all(rows.map(async row => ({
    ...row,
    url: await url(row.projectName),
  })))
}

/**
 * The setup status of an attached worktree with the step and start of its
 * running operation: its own until it is ready, then those of its host.
 */
function setupState(state: AttachedState, host: { status?: string, step?: string | null, startedAt?: string } | undefined) {
  const { status, step, startedAt } = state.status !== 'ready'
    ? state
    : host ?? {}
  return { status, step, startedAt }
}

/** The host environment of an attached worktree as `wt ls` and `wt info` report it. */
function hostWorktree(state: AttachedState, host: { path: string } | undefined): manage.HostWorktree {
  return {
    name: state.host.name,
    path: host?.path ?? '-',
    repository: state.host.repositoryRoot,
    gitCommonDir: state.host.gitCommonDir,
  }
}

async function listedEnvironments(cwd: string) {
  const { gitCommonDir } = await repositoryInfo(cwd)
  const states = await new AttachedStore(gitCommonDir).list()
  if (states.length === 0)
    return manage.listEnvironments(cwd)
  // One docker ps serves the own and the attached worktrees.
  const dockerStatus = await manage.dockerStatuses(cwd)
  const own = await manage.listEnvironments(cwd, dockerStatus)
  const rows = await Promise.all(states.map(async (state) => {
    const host = await attachedHost(state)
    return {
      name: state.name,
      branch: state.branch,
      path: state.path,
      ...setupState(state, host),
      projectName: host?.projectName ?? '-',
      dockerStatus: host === undefined
        ? 'missing'
        : dockerStatus(host.projectName),
      host: hostWorktree(state, host),
    }
  }))
  return [
    ...own,
    ...rows,
  ].sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Names and branches of all environments, read from the state files only.
 * It never asks Docker, so shell completion stays fast.
 */
export async function listEnvironmentNames(cwd: string) {
  const { gitCommonDir } = await repositoryInfo(cwd)
  const [own, attached] = await Promise.all([
    new StateStore(gitCommonDir).list(),
    new AttachedStore(gitCommonDir).list(),
  ])
  return [
    ...own,
    ...attached,
  ]
    .map(({ name, branch }) => ({ name, branch }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * The path of an environment's worktree, read from the state files only. It
 * never asks Docker, so `wt path` and `wt cd` stay fast.
 */
export async function environmentPath(name: string, cwd: string) {
  const { gitCommonDir } = await repositoryInfo(cwd)
  const state = await new AttachedStore(gitCommonDir).find(name) ?? await new StateStore(gitCommonDir).get(name)
  return state.path
}

/**
 * Names of the environments whose Compose services run. It asks Docker once
 * and gives up after `timeout` milliseconds, so it suits shell completion.
 */
export async function runningEnvironmentNames(cwd: string, timeout: number) {
  const { gitCommonDir } = await repositoryInfo(cwd)
  const [own, attached, dockerStatus] = await Promise.all([
    new StateStore(gitCommonDir).list(),
    new AttachedStore(gitCommonDir).list(),
    manage.dockerStatuses(cwd, timeout),
  ])
  const projects = [
    ...own,
    ...await Promise.all(attached.map(async state => ({ name: state.name, projectName: (await attachedHost(state))?.projectName }))),
  ]
  return new Set(projects
    .filter(({ projectName }) => projectName !== undefined && dockerStatus(projectName).startsWith('running'))
    .map(({ name }) => name))
}

export async function inspectEnvironment(name: string, cwd: string) {
  const target = await findAttached(name, cwd)
  if (target === undefined)
    return manage.inspectEnvironment(name, cwd)
  const { state } = target
  const host = await attachedHost(state)
  const details = host === undefined
    ? {
        projectName: '-',
        volumes: {},
        containers: [],
        status: state.status,
        error: state.error,
      }
    : await manage.inspectState(host, cwd)
  return {
    ...details,
    name: state.name,
    branch: state.branch,
    path: state.path,
    ...setupState(state, details),
    error: state.error ?? details.error,
    host: hostWorktree(state, host),
  }
}

export async function composeOperation(name: string, action: 'start' | 'stop' | 'restart' | 'docker', args: string[], cwd: string, progress?: ProgressReporter) {
  const target = await findAttached(name, cwd)
  if (target === undefined)
    return manage.composeOperation(name, action, args, cwd, progress)
  const { state } = target
  if (state.status !== 'ready' && action !== 'docker')
    throw new WtError('not_ready', `Worktree ${name} is ${state.status}. Run wt reset ${name} to retry setup or wt rm ${name} to remove it.`)
  const hostStore = new StateStore(state.host.gitCommonDir)
  const unlock = action === 'docker'
    ? undefined
    : await hostStore.lockWorktree(state.host.name)
  try {
    return await manage.runManagedCompose(await hostStore.get(state.host.name), action, args, progress)
  }
  finally { await unlock?.() }
}

export async function removeEnvironment(name: string, cwd: string, force = false, confirm?: ConfirmationHandler, progress?: ProgressReporter) {
  const target = await findAttached(name, cwd)
  return target === undefined
    ? manage.removeEnvironment(name, cwd, force, confirm, progress)
    : removeAttached(target, cwd, force, confirm, progress)
}

export async function resetEnvironment(name: string, cwd: string, force = false, confirm?: ConfirmationHandler, progress?: ProgressReporter) {
  const target = await findAttached(name, cwd)
  return target === undefined
    ? manage.resetEnvironment(name, cwd, force, confirm, progress)
    : resetAttached(target, force, confirm, progress)
}
