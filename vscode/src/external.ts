import type { Claims } from './claims.js'
import type { Environment } from './cli.js'
import type { Operations } from './operations.js'
import type { Repository } from './repositories.js'
import type { EnvironmentStore } from './store.js'
import type { TerminalRuns } from './terminal-runs.js'
import type { EnvironmentNode } from './tree.js'
import { existsSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import * as vscode from 'vscode'
import { WtError } from './cli.js'
import { internalCommands } from './commands.js'
import { announceReady } from './create.js'
import { contains } from './environments.js'
import { commandTarget } from './markdown.js'

/*
 * Notifications for operations that were started outside this window, such
 * as `wt create` in a terminal or in another window. A window notices them
 * through the refreshes of the view: an environment that is being created,
 * reset or removed, which this window does not run itself. `startedAt` tells
 * the runs of an environment apart.
 *
 * Every window with the repository open notices the run, and the windows
 * claim each notification with a marker file, so exactly one shows it:
 * - The focused window shows the progress, or else the first window that
 *   gets the focus while the run goes on.
 * - The result goes to the window that is focused when the run ends, or
 *   else to the first window that gets the focus afterwards.
 * - A window that runs the operation itself, through the operation runner,
 *   claims both at once and shows them as its own.
 * - A window whose terminal runs the wt command claims both at once. It
 *   shows only the result, because the terminal shows the progress.
 * - A window that has the worktree of a reset or removal open shows its own
 *   notice of it, whatever its claim of the progress gives. When its folder
 *   is gone, `wt ls` can fail there, so it takes that as the removal.
 * A notification that no window has shown expires 30 minutes after the
 * window last saw progress, that is the start or a new step, or the result.
 */

/** How long a notification waits for a window that shows it. */
export const expiry = 30 * 60 * 1000

type Activity = 'creating' | 'resetting' | 'removing'

const verbs: Record<Activity, string> = {
  creating: 'Creating',
  resetting: 'Resetting',
  removing: 'Removing',
}

const actions = {
  creating: 'create',
  resetting: 'reset',
  removing: 'rm',
} as const

function isActivity(status: string | null): status is Activity {
  return status !== null && Object.hasOwn(verbs, status)
}

/**
 * How a run ended. `gone` has nothing to say, such as a create whose worktree
 * is gone again or a run that another one replaced.
 */
type Outcome = 'ready' | 'failed' | 'removed' | 'gone'

/** A claim that is unknown, being made, won or lost. */
type Claim = undefined | 'pending' | boolean

interface Run {
  key: string
  repository: Repository
  name: string
  startedAt: string
  activity: Activity
  step: string | null
  /** When this window last saw progress: when wt started the run, or a new step. */
  progressAt: number
  /** A terminal of this window runs it, and shows the progress itself. */
  ownTerminal: boolean
  /** This window has the worktree open. */
  affected: boolean
  /** The worktree, or null when it has none yet. */
  path: string | null
  progressClaim: Claim
  resultClaim: Claim
  /** The progress notification this window shows. */
  progress?: { report: () => void, done: () => void }
  outcome?: Outcome
  endedAt?: number
}

/** The labels of the buttons of the notices. */
export const externalTitles = {
  showInSidebar: 'Show in Sidebar',
  closeWindow: 'Close Window',
} as const

/** What the notifications need from the rest of the extension. */
export interface ExternalContext {
  store: Pick<EnvironmentStore, 'list' | 'onDidChange' | 'info'>
  /** Tells the operations of this window, and shows a failed setup with its next steps. */
  operations: Pick<Operations, 'activity' | 'reportError'>
  terminals: Pick<TerminalRuns, 'ran'>
  claims: Pick<Claims, 'claim'>
  /** Has the paths of the workspace folders, to recognize the worktree this window has open. */
  workspace: { readonly folders: readonly string[] }
  /** Shows an environment in the Worktrees view. */
  reveal: (node: EnvironmentNode) => Thenable<void>
  now?: () => number
}

/** How a claim of a notification of a run is named. */
function claimId(kind: 'progress' | 'result', commonDir: string, name: string, startedAt: string) {
  return JSON.stringify([kind, commonDir, name, startedAt])
}

/** The longest step a progress notification shows, so that VS Code, which cuts a message at 1000 characters, keeps the link. */
export const stepLength = 200

/**
 * A step as the message of a notification shows it. A step can quote a hook
 * command, so it is cut short, and `](` is broken up, so that no part of it
 * becomes a link.
 */
function shownStep(step: string) {
  const short = step.length > stepLength
    ? `${step.slice(0, stepLength - 1)}…`
    : step
  return short.replaceAll('](', '] (')
}

function keyOf(commonDir: string, name: string) {
  return `${commonDir}\0${name}`
}

/** The outcome of a run whose environment is still listed, with its status. */
function outcomeOf(activity: Activity, status: string | null): Outcome {
  if (status === 'failed')
    return 'failed'
  return status === 'ready' && activity !== 'removing'
    ? 'ready'
    : 'gone'
}

/** Shows the notifications of operations that were started outside this window. */
export class ExternalOperations implements vscode.Disposable {
  private readonly runs = new Map<string, Run>()
  /** The start of the last operation that this window runs itself, by environment, whose notifications it has claimed. */
  private readonly own = new Map<string, string>()
  private readonly subscriptions: Array<{ dispose: () => unknown }>
  private readonly now: () => number
  private disposed = false

  constructor(private readonly context: ExternalContext) {
    this.now = context.now ?? Date.now
    this.subscriptions = [
      context.store.onDidChange(() => this.observe()),
      // The data of a run that goes on is refreshed on focus, which settles it once it has arrived.
      vscode.window.onDidChangeWindowState(({ focused }) => {
        if (focused)
          this.settle(false)
      }),
      vscode.commands.registerCommand(internalCommands.showEnvironment, async (commonDir: string, name: string) => {
        const node = this.nodeOf(commonDir, name)
        if (node !== undefined)
          await context.reveal(node)
      }),
    ]
  }

  dispose() {
    this.disposed = true
    for (const run of this.runs.values())
      run.progress?.done()
    this.runs.clear()
    for (const subscription of this.subscriptions)
      subscription.dispose()
  }

  /** Follows the runs the refreshed environments show, then shows what this window has to. */
  private observe() {
    const now = this.now()
    const states = this.context.store.list()
    for (const run of [
      ...this.runs.values(),
    ]) {
      if (!states.some(({ repository }) => repository.commonDir === run.repository.commonDir))
        this.forget(run)
    }
    for (const { repository, environments } of states) {
      if (environments === undefined) {
        this.observeFailure(repository, now)
        continue
      }
      for (const environment of environments)
        this.observeEnvironment(repository, environment, environments, now)
      for (const run of this.runs.values()) {
        if (run.repository.commonDir === repository.commonDir && run.outcome === undefined && !environments.some(({ name }) => name === run.name)) {
          this.end(run, run.activity === 'removing'
            ? 'removed'
            : 'gone', now)
        }
      }
    }
    this.settle(true)
  }

  /**
   * Ends the removal of the worktree this window has open once its folder is
   * gone. `wt ls` fails then when the window has no other folder of the
   * repository, because it runs in the removed one.
   */
  private observeFailure(repository: Repository, now: number) {
    for (const run of this.runs.values()) {
      if (run.repository.commonDir === repository.commonDir && run.outcome === undefined && run.affected && run.activity === 'removing' && !existsSync(run.path as string))
        this.end(run, 'removed', now)
    }
  }

  private observeEnvironment(repository: Repository, environment: Environment, environments: readonly Environment[], now: number) {
    const key = keyOf(repository.commonDir, environment.name)
    const run = this.runs.get(key)
    const external = this.isExternal(repository, environment)
    this.claimOwn(key, repository, environment)
    if (run !== undefined && run.outcome === undefined && run.startedAt === environment.startedAt && external) {
      this.progressed(run, repository, environment.step ?? null, now)
      return
    }
    if (run !== undefined)
      this.replace(run, environment.status, now)
    if (external)
      this.runs.set(key, this.start(key, repository, environment, environments, now))
  }

  /**
   * Claims the notifications of an operation that this window runs itself,
   * so that no other window announces it as one started outside.
   */
  private claimOwn(key: string, repository: Repository, { name, status, startedAt }: Environment) {
    if (!isActivity(status) || typeof startedAt !== 'string' || this.context.operations.activity(repository, name) === undefined || this.own.get(key) === startedAt)
      return
    this.own.set(key, startedAt)
    for (const kind of ['progress', 'result'] as const)
      void this.context.claims.claim(claimId(kind, repository.commonDir, name, startedAt))
  }

  /** Whether the environment shows a run that this window does not run itself. */
  private isExternal(repository: Repository, { name, status, startedAt }: Environment) {
    return isActivity(status) && typeof startedAt === 'string' && this.context.operations.activity(repository, name) === undefined
  }

  /** Takes the step of a run that goes on. */
  private progressed(run: Run, repository: Repository, step: string | null, now: number) {
    run.repository = repository
    if (run.step !== step) {
      run.step = step
      run.progressAt = now
      run.progress?.report()
    }
  }

  /** Ends a run that the environment no longer shows. A new run makes the result of the last one stale. */
  private replace(run: Run, status: string | null, now: number) {
    const busy = isActivity(status)
    if (run.outcome === undefined) {
      this.end(run, busy
        ? 'gone'
        : outcomeOf(run.activity, status), now)
    }
    if (busy)
      this.forget(run)
  }

  /** Follows a run that the environment shows. */
  private start(key: string, repository: Repository, environment: Environment, environments: readonly Environment[], now: number): Run {
    const activity = environment.status as Activity
    const startedAt = environment.startedAt as string
    const { name, path, step = null } = environment
    const started = Date.parse(startedAt)
    const main = basename(repository.commonDir) === '.git'
      ? [
          dirname(repository.commonDir),
        ]
      : []
    const folders = [
      ...repository.folders,
      ...main,
      ...environments.flatMap(({ path: folder }) => folder === null
        ? []
        : [folder]),
    ]
    return {
      key,
      repository,
      name,
      startedAt,
      activity,
      step,
      progressAt: Number.isNaN(started)
        ? now
        : Math.min(started, now),
      ownTerminal: !Number.isNaN(started) && this.context.terminals.ran({
        action: actions[activity],
        name,
        path,
        startedAt: started,
        folders,
      }),
      affected: activity !== 'creating' && path !== null && this.context.workspace.folders.some(folder => contains(path, folder)),
      path,
      progressClaim: undefined,
      resultClaim: undefined,
    }
  }

  private end(run: Run, outcome: Outcome, now: number) {
    run.outcome = outcome
    run.endedAt = now
    run.progress?.done()
    run.progress = undefined
  }

  /** Stops following a run. Only the run that is tracked for its environment gets here. */
  private forget(run: Run) {
    this.runs.delete(run.key)
    run.progress?.done()
    run.progress = undefined
  }

  private tracked(run: Run) {
    return !this.disposed && this.runs.get(run.key) === run
  }

  private fresh(time: number) {
    return this.now() - time <= expiry
  }

  /** Claims and shows what this window has to show. Runs that go on are left for when their data is fresh. */
  private settle(running: boolean) {
    for (const run of [
      ...this.runs.values(),
    ]) {
      if (run.outcome !== undefined)
        this.settleResult(run)
      else if (running)
        this.settleProgress(run)
    }
  }

  private settleProgress(run: Run) {
    if (run.progressClaim !== undefined || !this.fresh(run.progressAt))
      return
    if (run.ownTerminal) {
      run.progressClaim = 'pending'
      run.resultClaim = 'pending'
      void Promise.all([
        this.claim(run, 'progress'),
        this.claim(run, 'result'),
      ]).then(([progress, result]) => {
        run.progressClaim = progress
        run.resultClaim = result
        this.settleClaimed(run)
      })
      return
    }
    // The window that has the worktree open shows its notice anyway, and claims the progress so that no window that gets the focus later shows it too.
    if (!run.affected && !vscode.window.state.focused)
      return
    run.progressClaim = 'pending'
    if (run.affected)
      this.showProgress(run)
    void this.claim(run, 'progress').then((claimed) => {
      run.progressClaim = claimed
      if (claimed && !run.affected && run.outcome === undefined && this.tracked(run))
        this.showProgress(run)
      this.settleClaimed(run)
    })
  }

  /** Settles the result of a run that has ended while this window claimed it. */
  private settleClaimed(run: Run) {
    if (run.outcome !== undefined && this.tracked(run))
      this.settleResult(run)
  }

  private settleResult(run: Run) {
    if (run.progressClaim === 'pending' || run.resultClaim === 'pending')
      return
    if (run.outcome === 'removed' && run.affected) {
      this.forget(run)
      void this.announceRemoved(run)
      return
    }
    if (run.outcome === 'gone' || run.resultClaim === false || (run.resultClaim === undefined && !this.fresh(run.endedAt as number))) {
      this.forget(run)
      return
    }
    if (run.resultClaim === true) {
      this.forget(run)
      void this.announceResult(run)
      return
    }
    if (!vscode.window.state.focused)
      return
    run.resultClaim = 'pending'
    void this.claim(run, 'result').then((claimed) => {
      run.resultClaim = claimed
      this.settleClaimed(run)
    })
  }

  private async claim(run: Run, kind: 'progress' | 'result') {
    return this.context.claims.claim(claimId(kind, run.repository.commonDir, run.name, run.startedAt))
  }

  private nodeOf(commonDir: string, name: string): EnvironmentNode | undefined {
    for (const { repository, environments = [] } of this.context.store.list()) {
      const environment = repository.commonDir === commonDir
        ? environments.find(candidate => candidate.name === name)
        : undefined
      if (environment !== undefined)
        return { kind: 'environment', repository, environment }
    }
    return undefined
  }

  /** What the progress notification says, with the current step and a link that shows the environment. */
  private progressMessage({ activity, name, affected, step, repository }: Run) {
    const what = affected
      ? `${verbs[activity]} ${name}, the worktree of this window, started outside this window`
      : `${verbs[activity]} ${name}, started outside this window`
    const link = commandTarget(internalCommands.showEnvironment, [repository.commonDir, name])
    return `${what}${step === null
      ? '.'
      : `: ${shownStep(step)}.`} [${externalTitles.showInSidebar}](${link})`
  }

  /** Shows the progress of a run until it ends, or this window forgets it. */
  private showProgress(run: Run) {
    // VS Code runs the task at once, so it cannot miss the end of the run.
    void vscode.window.withProgress({ location: vscode.ProgressLocation.Notification }, async progress => new Promise<void>((resolve) => {
      run.progress = {
        report: () => progress.report({
          message: this.progressMessage(run),
        }),
        done: resolve,
      }
      run.progress.report()
    }))
  }

  /** Says how a run ended, as if this window had run it. */
  private async announceResult({ repository, name, activity, outcome }: Run) {
    const node = this.nodeOf(repository.commonDir, name)
    if (outcome === 'removed') {
      await vscode.window.showInformationMessage(`${name} was removed.`)
    }
    else if (outcome === 'ready') {
      if (node !== undefined)
        await announceReady(node)
    }
    else {
      const info = await this.context.store.info(repository, name)
      const reason = info instanceof Error
        ? null
        : info.error
      const what = activity === 'removing'
        ? `Removing ${name}`
        : `Setting up ${name}`
      this.context.operations.reportError(what, new WtError('setup_failed', reason === null
        ? `${what} failed.`
        : `${what} failed: ${reason}`), { node })
    }
  }

  /** Tells this window that the worktree it has open was removed. */
  private async announceRemoved({ name }: Run) {
    const choice = await vscode.window.showWarningMessage(`${name}, the worktree of this window, was removed.`, externalTitles.closeWindow)
    if (choice === externalTitles.closeWindow)
      await vscode.commands.executeCommand('workbench.action.closeWindow')
  }
}
