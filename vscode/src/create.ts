import type { Exec } from './cli.js'
import type { OperationOutcome, OperationRequest, Operations } from './operations.js'
import type { StepResult } from './quick-input.js'
import type { Repository } from './repositories.js'
import type { EnvironmentStore } from './store.js'
import type { EnvironmentNode, Node } from './tree.js'
import * as vscode from 'vscode'
import { itemCommands } from './commands.js'
import { contains } from './environments.js'
import { mainCheckoutOf, mainOperationName, mainRequest } from './main-checkout.js'
import { nextStepTitles } from './operations.js'
import { askPick, askText, back, fuzzyMatches } from './quick-input.js'

/*
 * Create Environment: asks for the repository when the workspace has
 * several, then for the name and the start point of the new worktree, and
 * runs `wt create` through the operation runner. When it runs in the main
 * checkout and the Compose project there, whose volumes it copies, is not
 * running, it offers to start that first. Once the environment is ready, it
 * reveals its row and offers to open it.
 */

/** What Create Environment needs from the rest of the extension. */
export interface CreateContext {
  operations: Pick<Operations, 'settled'> & { run: (request: OperationRequest) => Promise<OperationOutcome<unknown>> }
  store: Pick<EnvironmentStore, 'list' | 'refreshEnvironments'>
  /** Runs Git, to list the branches and tags. */
  exec: Exec
  /** Shows an environment in the Worktrees view and selects it. */
  reveal: (node: EnvironmentNode) => Thenable<void>
}

export const createTitle = 'Create Environment'

/** The buttons of the notification of a new environment. */
export const readyTitles = {
  openInNewWindow: 'Open in New Window',
  openUrl: 'Open URL',
} as const

/** The confirm button of the dialog that offers to start the main Compose project first. VS Code adds Cancel. */
export const startAndCreateTitle = 'Start and Create'

/** wt's rules for a name, from `validateCreateInput` of the CLI. */
const namePattern = /^\w[\w.-]*(?:\/\w[\w.-]*)*$/

/** Why wt would refuse the name, or why it is taken, or undefined when wt accepts it. */
export function nameProblem(name: string, taken: readonly string[]) {
  if (!namePattern.test(name))
    return 'Name must be a slash-separated path of letters, digits, dots, underscores, or hyphens.'
  if (name.split('/').some(segment => segment.includes('..') || segment.endsWith('.') || segment.endsWith('.lock')))
    return 'Name segments must not contain .. or end with . or .lock.'
  // wt compares names regardless of case.
  if (taken.some(existing => existing.toLowerCase() === name.toLowerCase()))
    return `An environment named ${name} exists already.`
  return undefined
}

/** A branch or tag from `git for-each-ref`. */
interface Ref {
  /** The short name, such as `main`, `origin/main` or `v1.0.0`. */
  name: string
  kind: 'branch' | 'remote' | 'tag'
  /** The worktree that has a local branch checked out, or an empty string. */
  worktree: string
}

const refKinds = [
  {
    prefix: 'refs/heads/',
    kind: 'branch',
    icon: 'git-branch',
    separator: 'Branches',
  },
  {
    prefix: 'refs/remotes/',
    kind: 'remote',
    icon: 'cloud',
    separator: 'Remote branches',
  },
  {
    prefix: 'refs/tags/',
    kind: 'tag',
    icon: 'tag',
    separator: 'Tags',
  },
] as const

/** Lists the branches, remote branches and tags of a repository, the most recent first, or none when Git fails. */
async function listRefs(repository: Repository, exec: Exec): Promise<Ref[]> {
  try {
    const { stdout } = await exec('git', [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname)%09%(worktreepath)',
      'refs/heads',
      'refs/remotes',
      'refs/tags',
    ], repository.cwd)
    return stdout.split('\n').flatMap((line) => {
      const [refname, worktree = ''] = line.split('\t')
      const kind = refKinds.find(({ prefix }) => refname.startsWith(prefix))
      if (kind === undefined)
        return []
      const name = refname.slice(kind.prefix.length)
      // The symbolic `origin/HEAD` names no branch of its own.
      return kind.kind === 'remote' && name.endsWith('/HEAD')
        ? []
        : [
            { name, kind: kind.kind, worktree },
          ]
    })
  }
  catch {
    return []
  }
}

/** The branch the repository's folder has checked out, or undefined when its HEAD is detached or Git fails. */
async function currentBranch(repository: Repository, exec: Exec) {
  try {
    const { stdout } = await exec('git', [
      'symbolic-ref',
      '--quiet',
      '--short',
      'HEAD',
    ], repository.cwd)
    return stdout.trim() || undefined
  }
  catch {
    return undefined
  }
}

interface RefItem extends vscode.QuickPickItem {
  ref?: string
}

/** The items of a pick of refs, grouped by kind with separators. */
function refItems(refs: readonly Ref[]): RefItem[] {
  return refKinds.flatMap(({ kind, icon, separator }) => {
    const matching = refs.filter(ref => ref.kind === kind)
    return matching.length === 0
      ? []
      : [
          { label: separator, kind: vscode.QuickPickItemKind.Separator },
          ...matching.map(({ name, worktree }) => ({
            label: `$(${icon}) ${name}`,
            description: worktree === ''
              ? undefined
              : `checked out at ${worktree}`,
            ref: name,
          })),
        ]
  })
}

/**
 * The item for a typed ref, only when no listed ref matches it. Otherwise
 * the user is filtering the list, and Enter picks the listed ref that
 * matches, not the fragment typed so far.
 */
function typedRef(description: string) {
  return (value: string, listed: readonly RefItem[]): RefItem | undefined => listed.some(({ ref }) => ref !== undefined && fuzzyMatches(ref, value))
    ? undefined
    : { label: value, description, ref: value }
}

/** What the start point pick offers. */
interface StartItem extends vscode.QuickPickItem {
  start: 'head' | 'from' | 'branch' | 'existing'
}

/**
 * The start points for a new environment. When a local branch has the name
 * already, wt cannot create it, so the pick offers to check that branch out
 * instead of the new branches.
 */
function startItems(name: string, branch: string | undefined, exists: boolean): StartItem[] {
  const pickBranch: StartItem = {
    label: 'Check out an existing branch...',
    detail: `local or remote · wt create ${name} --branch <branch>`,
    start: 'branch',
  }
  if (exists) {
    return [
      {
        label: `Check out existing branch ${name}`,
        description: 'a local branch has the name already',
        detail: `wt create ${name} --branch ${name}`,
        start: 'existing',
      },
      pickBranch,
    ]
  }
  return [
    {
      label: 'New branch from HEAD',
      description: branch ?? 'detached HEAD',
      detail: `wt create ${name}`,
      start: 'head',
    },
    {
      label: 'New branch from another ref...',
      detail: `wt create ${name} --from <ref>`,
      start: 'from',
    },
    pickBranch,
  ]
}

/** The arguments of `wt create` that choose the start point, or `back` or undefined. */
async function askStartPoint(context: CreateContext, repository: Repository, name: string, step: [number, number]): Promise<StepResult<string[]>> {
  const refs = listRefs(repository, context.exec)
  const [branch, listed] = await Promise.all([
    currentBranch(repository, context.exec),
    refs,
  ])
  const items = startItems(name, branch, listed.some(ref => ref.kind === 'branch' && ref.name === name))
  for (;;) {
    const choice = await askPick({
      title: createTitle,
      step,
      back: true,
      placeholder: `Branch for ${name}`,
      items,
    })
    if (choice === undefined || choice === back)
      return choice
    if (choice.start === 'head')
      return []
    if (choice.start === 'existing')
      return ['--branch', name]
    const ref = await askPick<RefItem>(choice.start === 'from'
      ? {
          title: createTitle,
          back: true,
          placeholder: `Branch, tag or other ref to create ${name} from`,
          items: refs.then(refItems),
          typed: typedRef('typed ref'),
        }
      : {
          title: createTitle,
          back: true,
          placeholder: `Branch to check out in ${name}`,
          items: refs.then(all => refItems(all.filter(({ kind }) => kind !== 'tag'))),
          typed: typedRef('typed branch, looked up on the remotes'),
        })
    if (ref === undefined)
      return undefined
    if (ref !== back) {
      return [
        choice.start === 'from'
          ? '--from'
          : '--branch',
        ref.ref as string,
      ]
    }
  }
}

/**
 * The repository of the active editor, if the workspace has it. For a
 * repository nested in the checkout of another, such as a plugin, the
 * innermost folder that contains the file wins.
 */
function activeRepository(repositories: readonly Repository[]) {
  const uri = vscode.window.activeTextEditor?.document.uri
  if (uri?.scheme !== 'file')
    return undefined
  let best: { repository: Repository, length: number } | undefined
  for (const repository of repositories) {
    for (const folder of repository.folders) {
      if (contains(folder, uri.fsPath) && folder.length > (best?.length ?? -1))
        best = { repository, length: folder.length }
    }
  }
  return best?.repository
}

async function askRepository(repositories: readonly Repository[]): Promise<StepResult<Repository>> {
  const items = repositories.map(repository => ({ label: repository.name, description: repository.cwd, repository }))
  const active = activeRepository(repositories)
  const choice = await askPick({
    title: createTitle,
    step: [1, 3],
    back: false,
    placeholder: 'Repository to create the environment in',
    items,
    active: items.find(item => item.repository === active),
  })
  return choice === undefined || choice === back
    ? choice
    : choice.repository
}

/** The names of the environments of a repository, as the view lists them. */
function namesIn(context: CreateContext, repository: Repository) {
  const state = context.store.list().find(candidate => candidate.repository.commonDir === repository.commonDir)
  return (state?.environments ?? []).map(({ name }) => name)
}

/** What `wt create` gets. */
interface CreateInput {
  repository: Repository
  name: string
  /** `--from <ref>` or `--branch <branch>`, or nothing. */
  start: string[]
}

/**
 * Asks for the repository, unless there is one or the command got one, then
 * for the name and the start point. Back keeps the name that was typed.
 */
async function askCreateInput(context: CreateContext, given: Repository | undefined): Promise<CreateInput | undefined> {
  const repositories = given === undefined
    ? context.store.list().map(({ repository }) => repository)
    : [given]
  if (repositories.length === 0)
    return undefined
  const steps = repositories.length > 1
    ? 3
    : 2
  let repository = repositories[0]
  let name = ''
  let step: 'repository' | 'name' | 'start' = steps === 3
    ? 'repository'
    : 'name'
  for (;;) {
    if (step === 'repository') {
      const chosen = await askRepository(repositories)
      if (chosen === undefined || chosen === back)
        return undefined
      repository = chosen
      step = 'name'
      continue
    }
    if (step === 'name') {
      const taken = namesIn(context, repository)
      const entered = await askText({
        title: createTitle,
        step: [steps - 1, steps],
        back: steps === 3,
        value: name,
        prompt: 'Worktree name, also used for the new branch. Press Enter to continue.',
        placeholder: 'Worktree name',
        validate: value => nameProblem(value, taken),
        changed: (value) => {
          name = value
        },
      })
      if (entered === undefined)
        return undefined
      if (entered === back) {
        step = 'repository'
        continue
      }
      step = 'start'
      continue
    }
    const start = await askStartPoint(context, repository, name, [steps, steps])
    if (start === undefined)
      return undefined
    if (start === back) {
      step = 'name'
      continue
    }
    return { repository, name, start }
  }
}

/** The row of an environment, once the store has it. */
function findEnvironment(context: CreateContext, repository: Repository, name: string): EnvironmentNode | undefined {
  for (const state of context.store.list()) {
    const environment = state.repository.commonDir === repository.commonDir
      ? state.environments?.find(candidate => candidate.name === name)
      : undefined
    if (environment !== undefined)
      return { kind: 'environment', repository: state.repository, environment }
  }
  return undefined
}

/**
 * Says that an environment is ready, with its URL, and offers to open it in
 * a new window or the browser.
 */
export async function announceReady(node: EnvironmentNode) {
  const { name, url } = node.environment
  const buttons = url === null
    ? [readyTitles.openInNewWindow]
    : [readyTitles.openInNewWindow, readyTitles.openUrl]
  const choice = await vscode.window.showInformationMessage(url === null
    ? `${name} is ready.`
    : `${name} is ready at ${url}`, ...buttons)
  if (choice === readyTitles.openInNewWindow)
    await vscode.commands.executeCommand(itemCommands.openInNewWindow, node)
  else if (choice === readyTitles.openUrl)
    await vscode.commands.executeCommand(itemCommands.openUrl, node)
}

/**
 * Says what a cancelled `wt create` left. wt stops at the next step and
 * marks an environment whose worktree it has made as failed, so Reset sets
 * it up again and Remove discards it.
 */
async function announceCancelled(node: EnvironmentNode | undefined, name: string) {
  if (node === undefined) {
    void vscode.window.showInformationMessage(`Creating ${name} was cancelled before its worktree was created.`)
    return
  }
  const choice = await vscode.window.showWarningMessage(`Creating ${name} was cancelled. Its worktree is left with an unfinished setup.`, nextStepTitles.reset, nextStepTitles.remove)
  if (choice === nextStepTitles.reset)
    await vscode.commands.executeCommand(itemCommands.reset, node)
  else if (choice === nextStepTitles.remove)
    await vscode.commands.executeCommand(itemCommands.remove, node)
}

/**
 * Makes sure that the Compose project whose volumes `wt create` copies runs,
 * and resolves with whether to go on. wt copies the volumes of the checkout
 * it runs in, so this only matters when that is the main checkout, not a
 * worktree. The state comes fresh from `wt info --main`. While this window
 * runs an operation on the project, such as Start, it waits for it to end
 * and looks again. When the project is missing or not running, a dialog
 * offers to start it, and the progress of `docker compose up -d` names the
 * environment that follows. When wt found several projects, Start cannot
 * help, so `wt create` runs and says why it fails.
 */
async function startMainFirst(context: CreateContext, repository: Repository, name: string) {
  const mainCheckout = async () => {
    await context.store.refreshEnvironments(repository.commonDir, [])
    const state = context.store.list().find(candidate => candidate.repository.commonDir === repository.commonDir)
    return state === undefined
      ? undefined
      : mainCheckoutOf(state, repository.cwd)
  }
  let main = await mainCheckout()
  if (main !== undefined && await context.operations.settled(repository, mainOperationName(main)))
    main = await mainCheckout()
  if (main === undefined || main.error !== null || main.dockerStatus.startsWith('running'))
    return true
  const choice = await vscode.window.showWarningMessage(`The main Compose project of ${repository.name} is not running`, {
    modal: true,
    detail: `wt create copies the volumes of the main checkout. Start its project in ${main.projectDirectory} first?`,
  }, startAndCreateTitle)
  if (choice !== startAndCreateTitle)
    return false
  const request = mainRequest({ kind: 'main', repository, main }, 'start', `Starting ${repository.name}: docker compose up -d. Then creating ${name}.`)
  const outcome = await context.operations.run(request)
  return outcome.status === 'completed'
}

/** Asks for the new environment and creates it. `node` is the repository row it was run from, if any. */
async function create(context: CreateContext, node?: Node) {
  const input = await askCreateInput(context, node?.kind === 'repository'
    ? node.state.repository
    : undefined)
  if (input === undefined)
    return
  const { repository, name, start } = input
  if (!await startMainFirst(context, repository, name))
    return
  const outcome = await context.operations.run({
    repository,
    name,
    args: ['create', name, ...start],
    title: `Creating ${name}`,
    activity: 'creating',
    find: () => findEnvironment(context, repository, name),
    showOutput: true,
  })
  const created = findEnvironment(context, repository, name)
  if (outcome.status === 'cancelled') {
    await announceCancelled(created, name)
  }
  else if (outcome.status === 'completed') {
    if (created === undefined) {
      void vscode.window.showInformationMessage(`${name} is ready.`)
      return
    }
    // The notification matters more than the row, so a row that cannot be revealed does not keep it back.
    await Promise.resolve(context.reveal(created)).catch(() => undefined)
    await announceReady(created)
  }
}

/** Registers Create Environment. */
export function registerCreateCommand(context: CreateContext): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand(itemCommands.createEnvironment, async (node?: Node) => create(context, node)),
  ]
}
