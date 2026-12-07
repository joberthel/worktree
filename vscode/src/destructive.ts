import type { Exec, Wt } from './cli.js'
import type { ChooseEnvironment } from './commands.js'
import type { Link } from './linked.js'
import type { ErrorContext, OperationOutcome, OperationRequest, Operations } from './operations.js'
import type { MainWorktree, Repository } from './repositories.js'
import type { EnvironmentStore } from './store.js'
import type { EnvironmentTerminals } from './terminals.js'
import type { EnvironmentNode, Node } from './tree.js'
import { basename } from 'node:path'
import * as vscode from 'vscode'
import { WtError } from './cli.js'
import { environmentOf, internalCommands, itemCommands } from './commands.js'
import { contains } from './environments.js'
import { linkedCheckout, linkedRepositoryName, linkOf } from './linked.js'
import { mainCheckoutOf, mainRequest } from './main-checkout.js'
import { findCheckoutRoot, findMainWorktree } from './repositories.js'

/*
 * The commands of the context menu group `4_destructive`: Reset, Remove and
 * Unlock. Each one asks first with the plan that wt prints with `--dry-run`,
 * then runs the command with `--force` through the operation runner. wt
 * resets and removes a host environment together with the worktree of the
 * nested repository that it runs, and only from the nested repository, so
 * Reset and Remove of a host environment run there.
 */

/** What `wt reset`, `wt rm` and `wt unlock` print with `--dry-run`: what their confirmation shows. */
export interface Plan {
  title: string
  details: Array<{ label: string, value: string }>
  note: string
}

/** What the destructive commands need from the rest of the extension. */
export interface DestructiveContext {
  operations: Pick<Operations, 'reportError' | 'activity'> & { run: (request: OperationRequest) => Promise<OperationOutcome<unknown>> }
  wt: Pick<Wt, 'json'>
  /** Runs Git, to find the main worktree of a repository. */
  exec: Exec
  /** Asks for the environment that a command run without a row, such as from the Command Palette, acts on. */
  choose: ChooseEnvironment
  terminals: Pick<EnvironmentTerminals, 'run'>
  /** What `wt info --main` reported, to start the project of a main checkout as its row does, and the repositories, to name the nested one. */
  store: Pick<EnvironmentStore, 'list'>
}

/** The confirm buttons of the dialogs. VS Code adds Cancel. */
export const confirmTitles = {
  reset: 'Reset',
  remove: 'Remove',
  /** Removes a host environment and the worktree of the nested repository that it runs. */
  removeBoth: 'Remove Both',
  unlock: 'Unlock',
} as const

/** Runs `wt <args> --dry-run` in `cwd` and resolves with the plan it prints. */
async function planOf({ wt }: DestructiveContext, args: readonly string[], cwd: string) {
  const command = `wt ${args.join(' ')} --dry-run`
  const { plan } = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: command }, async () => wt.json<{ plan?: Plan }>([...args, '--dry-run'], cwd))
  if (plan === undefined)
    throw new WtError('error', `${command} printed no plan. Update wt.`)
  return plan
}

/** Asks with a modal dialog that shows the plan, and `notice` after its note. Resolves with whether the user confirmed. */
async function confirm(plan: Plan, button: string, notice?: string) {
  const detail = [
    ...plan.details.map(({ label, value }) => `${label}: ${value}`),
    '',
    plan.note,
    ...(notice === undefined
      ? []
      : ['', notice]),
  ].join('\n')
  return await vscode.window.showWarningMessage(plan.title, { modal: true, detail }, button) === button
}

/**
 * Whether this window runs an operation on the environment, which it then
 * says. The menus hide Reset and Remove meanwhile, but the retry row, the
 * buttons of an error, and Retry can still run them.
 */
function isBusy(context: DestructiveContext, { repository, environment: { name } }: EnvironmentNode) {
  const activity = context.operations.activity(repository, name)
  if (activity !== undefined)
    void vscode.window.showInformationMessage(`${name} is still ${activity}.`)
  return activity !== undefined
}

/** Runs a command again on the environment, which asks again. */
function retryOf(command: string, node: EnvironmentNode) {
  return async () => vscode.commands.executeCommand(command, node)
}

/**
 * Where wt runs to reset or remove an environment, and the name it gets
 * there. For a host environment, that is the worktree of the nested
 * repository that it runs, in the checkout of the nested repository that
 * created it, and `both` names the pair, such as "demo/feature/x and the demo
 * worktree feature/x". Throws when no checkout of the nested repository is
 * left.
 */
function targetOf(context: DestructiveContext, { environment }: EnvironmentNode, cwd: string) {
  const link = linkOf(environment)
  if (link?.role !== 'hosts')
    return { name: environment.name, cwd, both: undefined }
  const nested = linkedRepositoryName(context.store.list(), link)
  const checkout = linkedCheckout(link)
  if (checkout === undefined)
    throw new WtError('error', `wt changes ${environment.name} only from ${nested}, but neither ${link.checkout} nor the main checkout of ${nested} exists.`)
  return { name: link.name, cwd: checkout, both: `${environment.name} and the ${nested} worktree ${link.name}` }
}

/** The plan of a dry run, and the target of a reset or removal, or undefined after the error has been reported. */
async function planFor(context: DestructiveContext, action: 'reset' | 'rm', node: EnvironmentNode, cwd: string, errorContext: ErrorContext) {
  try {
    const target = targetOf(context, node, cwd)
    const plan = await planOf(context, [action, target.name], target.cwd)
    return { target, plan }
  }
  catch (error) {
    context.operations.reportError(`${action === 'rm'
      ? 'Remove'
      : 'Reset'} ${node.environment.name}`, error as Error, errorContext)
    return undefined
  }
}

async function reset(context: DestructiveContext, node: EnvironmentNode) {
  const { repository, environment: { name } } = node
  const errorContext: ErrorContext = {
    node,
    retry: retryOf(itemCommands.reset, node),
  }
  if (isBusy(context, node))
    return
  const planned = await planFor(context, 'reset', node, repository.cwd, errorContext)
  if (planned === undefined)
    return
  const { target, plan } = planned
  const title = target.both === undefined
    ? plan.title
    : `Reset ${target.both}?`
  if (!await confirm({ ...plan, title }, confirmTitles.reset))
    return
  await context.operations.run({
    repository,
    name,
    args: ['reset', target.name, '--force'],
    title: `Resetting ${target.both ?? name}`,
    activity: 'resetting',
    ...errorContext,
    ...target.both === undefined
      ? {}
      : { cwd: target.cwd },
  })
}

/** The workspace folders inside a worktree, and the others. */
function windowFolders(path: string | null) {
  const all = vscode.workspace.workspaceFolders ?? []
  const inside = all.filter(({ uri }) => path !== null && uri.scheme === 'file' && contains(path, uri.fsPath))
  return {
    all,
    inside,
    others: all.filter(folder => !inside.includes(folder)),
  }
}

/** What the remove dialog says when this window has the worktree open. */
function windowNotice(others: number, main: MainWorktree | undefined) {
  const open = 'This window has the worktree open.'
  if (others > 0)
    return `${open} Its folders are closed afterwards.`
  return main === undefined || main.bare
    ? `${open} The folder is closed afterwards.`
    : `${open} ${main.path} opens in this window afterwards.`
}

/**
 * Takes the removed worktree out of this window: closes its workspace
 * folders when others are left, or else opens the main worktree, or closes
 * the folder of a bare repository.
 */
async function leaveWorktree(path: string | null, main: MainWorktree | undefined) {
  const { all, inside, others } = windowFolders(path)
  if (inside.length === 0)
    return
  if (others.length > 0)
    vscode.workspace.updateWorkspaceFolders(0, all.length, ...others.map(({ uri, name }) => ({ uri, name })))
  else if (main === undefined || main.bare)
    await vscode.commands.executeCommand('workbench.action.closeFolder')
  else
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(main.path), { forceReuseWindow: true })
}

/**
 * The worktree that a removal deletes: the environment's, or for the worktree
 * of a nested repository, the host worktree that contains it, which wt
 * removes too.
 */
function removedPath(link: Link | undefined, path: string | null) {
  return link?.role === 'hostedBy'
    ? link.path ?? path
    : path
}

/**
 * Removes an environment. wt refuses to remove the worktree it runs in, so
 * when the repository's folder is inside it, wt runs in the main worktree.
 * When this window has the worktree open, the dialog says what happens to
 * the window, which leaves the worktree once it is gone. A host environment
 * is removed with the worktree of the nested repository that it runs, by
 * `wt rm` in the nested repository, after one dialog that names both.
 */
async function remove(context: DestructiveContext, node: EnvironmentNode) {
  const { repository, environment: { name } } = node
  const errorContext: ErrorContext = {
    node,
    retry: retryOf(itemCommands.remove, node),
  }
  if (isBusy(context, node))
    return
  const path = removedPath(linkOf(node.environment), node.environment.path)
  const { inside, others } = windowFolders(path)
  const runsInside = path !== null && contains(path, repository.cwd)
  const main = inside.length > 0 || runsInside
    ? await findMainWorktree(repository, context.exec)
    : undefined
  const cwd = runsInside
    ? main?.path ?? repository.cwd
    : repository.cwd
  const planned = await planFor(context, 'rm', node, cwd, errorContext)
  if (planned === undefined)
    return
  const { target, plan } = planned
  const notice = inside.length > 0
    ? windowNotice(others.length, main)
    : undefined
  const confirmed = target.both === undefined
    ? await confirm(plan, confirmTitles.remove, notice)
    : await confirm({ ...plan, title: `Remove ${target.both}?` }, confirmTitles.removeBoth, notice)
  if (!confirmed)
    return
  const outcome = await context.operations.run({
    repository,
    name,
    args: ['rm', target.name, '--force'],
    title: `Removing ${target.both ?? name}`,
    activity: 'removing',
    cwd: target.cwd,
    ...errorContext,
  })
  if (outcome.status === 'completed')
    await leaveWorktree(path, main)
}

function isNotLocked(error: unknown) {
  return error instanceof WtError && error.code === 'not_locked'
}

/**
 * Removes the lock of an environment that a command left behind. When the
 * environment has no lock, it offers to remove the repository lock, which
 * blocks the environment too. An error offers no Unlock again, and Retry
 * asks again, because the lock can have changed. `cause` is the error whose
 * Unlock button ran the command. When neither lock exists, the lock it
 * names is another one, such as that of the source worktree, so it is shown
 * again: it names the worktree and the command that unlocks it.
 */
async function unlock(context: DestructiveContext, node: EnvironmentNode, cause?: unknown) {
  const { repository, environment: { name } } = node
  const errorContext: ErrorContext = {
    retry: retryOf(itemCommands.unlock, node),
  }
  let repositoryLock = false
  const argsOf = () => repositoryLock
    ? ['unlock', '--repository']
    : ['unlock', name]
  let plan: Plan
  try {
    plan = await planOf(context, argsOf(), repository.cwd).catch(async (error: unknown) => {
      if (!isNotLocked(error))
        throw error
      repositoryLock = true
      return planOf(context, argsOf(), repository.cwd)
    })
  }
  catch (error) {
    if (isNotLocked(error) && cause instanceof Error)
      context.operations.reportError(`Unlock ${name}`, cause, {})
    else if (isNotLocked(error))
      void vscode.window.showInformationMessage(`Neither ${name} nor its repository is locked.`)
    else
      context.operations.reportError(`Unlock ${name}`, error as Error, errorContext)
    return
  }
  if (!await confirm(plan, confirmTitles.unlock))
    return
  await context.operations.run({
    repository,
    name,
    args: [
      ...argsOf(),
      '--force',
    ],
    title: repositoryLock
      ? `Unlocking the repository of ${name}`
      : `Unlocking ${name}`,
    activity: 'unlocking',
    ...errorContext,
  })
}

/**
 * Starts the Compose project that wt copies volumes from, for an error
 * `no_compose_project`. When wt ran in the main checkout, it starts its
 * project as Start of its row does, which pins the project and shows it as
 * busy meanwhile. Otherwise it runs `docker compose up -d` in a terminal at
 * the top level of the checkout that wt ran in, where wt looks for the
 * project.
 */
async function startSourceProject(context: DestructiveContext, repository: Repository, folder: string) {
  const state = context.store.list().find(candidate => candidate.repository.commonDir === repository.commonDir)
  const main = state === undefined
    ? undefined
    : mainCheckoutOf(state, folder)
  if (main !== undefined) {
    await context.operations.run(mainRequest({ kind: 'main', repository, main }, 'start'))
    return
  }
  const cwd = await findCheckoutRoot(folder, context.exec) ?? folder
  context.terminals.run({
    repository,
    program: 'docker',
    cwd,
    args: ['compose', 'up', '-d'],
    name: `Compose: up -d (${basename(cwd)})`,
    icon: 'terminal',
    focus: false,
    shell: false,
  })
}

/**
 * Registers Reset, Remove and Unlock, and the command behind the button
 * "Run docker compose up -d". They ask for the environment when they
 * run from the Command Palette.
 */
export function registerDestructiveCommands(context: DestructiveContext): vscode.Disposable[] {
  const register = (command: string, run: (context: DestructiveContext, node: EnvironmentNode, cause?: unknown) => Promise<void>) => vscode.commands.registerCommand(command, async (node?: Node, cause?: unknown) => {
    const target = await environmentOf(node, context.choose, command)
    if (target !== undefined)
      await run(context, target, cause)
  })
  return [
    register(itemCommands.reset, reset),
    register(itemCommands.remove, remove),
    register(itemCommands.unlock, unlock),
    vscode.commands.registerCommand(internalCommands.startSourceProject, async (repository: Repository, folder: string) => startSourceProject(context, repository, folder)),
  ]
}
