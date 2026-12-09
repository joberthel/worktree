import type { Readable } from 'node:stream'
import type { Repository } from './repositories.js'
import type { EnvironmentStore } from './store.js'
import type { EnvironmentNode } from './tree.js'
import { spawn } from 'node:child_process'
import process from 'node:process'
import * as vscode from 'vscode'
import { parseJson, reportedError, WtError, WtNotFoundError } from './cli.js'
import { internalCommands, itemCommands } from './commands.js'
import { counterpart } from './linked.js'

/** The parts of a child process the runner uses. */
export interface OperationProcess {
  readonly stdout: Readable
  readonly stderr: Readable
  on: ((event: 'error', listener: (error: NodeJS.ErrnoException) => void) => unknown)
    & ((event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void) => unknown)
  kill: () => unknown
}

/** Starts a program with its arguments in `cwd`. */
export type SpawnOperation = (file: string, args: readonly string[], cwd: string) => OperationProcess

/**
 * Runs a program without a shell, so no argument is ever interpreted by one.
 * `WT_PROGRESS=json` makes wt print its progress as JSON lines, which tell
 * its steps from the output of hooks.
 */
function spawnProgram(file: string, args: readonly string[], cwd: string): OperationProcess {
  return spawn(file, [...args], {
    cwd,
    env: { ...process.env, NO_COLOR: '1', WT_PROGRESS: 'json' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

/** What the next steps of an error act on. Without it, an error only offers Show Output. */
export interface ErrorContext {
  /** The environment the failed command acted on, for Unlock, Reset and Remove. */
  node?: EnvironmentNode
  /** Runs the failed command again, for Retry. */
  retry?: () => unknown
  /** The repository wt ran for, for a step that needs no environment. It defaults to the one of `node`. */
  repository?: Repository
  /** The folder wt ran in, when it was not the repository's. */
  cwd?: string
  /** Whether every error offers Show Output, such as one of `wt create`, whose hooks printed why they failed. */
  showOutput?: boolean
}

/** An operation of wt that changes an environment, such as `wt stop`. */
export interface OperationRequest extends ErrorContext {
  /** The repository of the environment. wt runs in its folder. */
  repository: Repository
  /** The environment. This window runs one operation per environment at a time. */
  name: string
  /** The arguments of wt without `--format json`, such as `['stop', 'feature/login']`, or of `program`. */
  args: readonly string[]
  /**
   * The program to run instead of wt, such as `docker` for the project of the
   * main checkout. It gets the arguments as they are and prints no JSON, so
   * its exit code tells how it went, and the last line it printed on stderr
   * is its error.
   */
  program?: string
  /** The title of the progress notification, such as "Stopping feature/login". */
  title: string
  /** The state the environment is shown in meanwhile, such as "stopping". */
  activity: string
  /** The folder wt runs in, when it must not be the repository's, such as for removing the worktree of this window. */
  cwd?: string
  /**
   * Finds the environment once it has been refreshed, for an operation that
   * creates it. Its error is shown after the refresh, with the next steps
   * that act on the environment.
   */
  find?: () => EnvironmentNode | undefined
}

/** How an operation ended. */
export type OperationOutcome<T>
  = | { status: 'completed', result: T }
    | { status: 'failed', error: Error }
    /** The user cancelled it, and wt ended without finishing. */
    | { status: 'cancelled' }
    /** Another operation on the same environment was still running, so this one did not start. */
    | { status: 'busy' }

/** The label of the button that shows the wt output after an error. */
export const showOutput = 'Show Output'

/** The labels of the other next steps of an error, as in the mockup. */
export const nextStepTitles = {
  unlock: 'Unlock',
  reset: 'Reset',
  remove: 'Remove',
  retry: 'Retry',
  showDetails: 'Show Details',
  startSource: 'Run docker compose up -d',
} as const

/** A button of an error notification. */
interface NextStep {
  title: string
  run: () => unknown
}

/** How much of the end of wt's stderr is kept, to tell whether wt printed its error there. */
export const stderrTail = 65_536

interface RunningOperation {
  request: OperationRequest
  /** Resolves once the operation has ended and its environment has been refreshed. */
  done: Promise<void>
  process?: OperationProcess
  /** The end of what wt printed on stderr. */
  stderr: string
}

/** The longest step or line a progress notification shows, so that VS Code, which cuts a message at 1000 characters, keeps a link that follows it. */
export const stepLength = 200

/**
 * A step or a line of wt as the message of a progress notification shows it.
 * It can quote a hook command, so it is cut short, and `](` and `$(` are broken up.
 * The notification would make a link of the first, and the status bar, which
 * shows the progress while notifications are hidden, an icon of the second.
 * A zero-width space breaks up `$(`, so that a command such as `$(pwd)` still
 * reads as it is.
 */
export function shownStep(step: string) {
  const short = step.length > stepLength
    ? `${step.slice(0, stepLength - 1)}…`
    : step
  return short.replaceAll('](', '] (').replaceAll('$(', '$\u200B(')
}

/**
 * A group in brackets or pipes that holds only the drawing of a progress bar,
 * such as `[=====>     ]`, `[#####.....]`, `|████░░░░|` or `[━━━━╸━━━]`.
 * The range covers the box drawing and block characters. A group needs a
 * `#`, `=`, `>` or such a character, so that `[...]` stays text.
 */
const barGroup = /\[(?=[^\]]*[#=>\u2500-\u259F])[\s#*+.=>~\u2500-\u259F-]{3,}\]|\|(?=[^|]*[#=>\u2500-\u259F])[\s#*+.=>~\u2500-\u259F-]{3,}\|/g

/** A bar drawn without brackets, such as pip and rich draw it: 3 or more box drawing or block characters. */
const barRun = /[\u2500-\u259F]{3,}/g

/**
 * A line without the drawing of a progress bar, which the notification's own
 * bar replaces. The text, the percentage, sizes and speeds stay. A line
 * without a bar stays as it is, and a line that was only a bar is empty.
 */
export function progressText(line: string) {
  const text = line.replace(barGroup, ' ').replace(barRun, ' ')
  return text === line
    ? line
    : text.replace(/\s+/g, ' ').trim()
}

/** An event of wt's progress, from a line that wt printed with `WT_PROGRESS=json`. */
type ProgressEvent
  = | { status: 'started' | 'completed' | 'failed', label: string }
    | { status: 'log', label: string, text: string }

/** The event that a line of stderr holds, or undefined for a line of text, such as wt's error. */
export function progressEvent(line: string): ProgressEvent | undefined {
  if (!line.startsWith('{'))
    return undefined
  // A line that starts with `{` and parses is an object.
  let event: Record<string, unknown>
  try {
    event = JSON.parse(line) as Record<string, unknown>
  }
  catch {
    return undefined
  }
  const { label, status, text } = event
  if (typeof label !== 'string')
    return undefined
  if (status === 'log') {
    return typeof text === 'string'
      ? { status, label, text }
      : undefined
  }
  return status === 'started' || status === 'completed' || status === 'failed'
    ? { status, label }
    : undefined
}

/** Whether a step runs a hook, such as "Running worktree.after_create hook (inline script)", whose output the notification leaves out. */
export function isHookStep(label: string) {
  return /^Running (?:.+ )?(?:worktree|source)\.(?:before|after)_create hook \(/.test(label)
}

/**
 * The key of the operations on an environment. A name that starts with `:`,
 * which no worktree name can, names something that repositories share, such
 * as the project of a main checkout, so it is the key on its own.
 */
function keyOf(repository: Repository, name: string) {
  return name.startsWith(':')
    ? name
    : `${repository.commonDir}::${name}`
}

/** Splits a stream's text into lines. `end` passes on a last line without a line break. */
function lineSplitter(onLine: (line: string) => void) {
  let buffer = ''
  return {
    push: (chunk: string) => {
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop() as string
      for (const line of lines)
        onLine(line)
    },
    end: () => {
      onLine(buffer)
      buffer = ''
    },
  }
}

/**
 * Reads stderr into lines: of text, the label of a step that starts, and the
 * output of a step. `shows` tells whether the notification shows the line,
 * which it does not for the output of a hook. With `readsEvents`, a line can
 * be an event of wt, as `WT_PROGRESS=json` makes it print them.
 */
function stderrReader(readsEvents: boolean, onLine: (line: string, shows: boolean) => void) {
  // The output of a step comes in chunks that need not end with a line break.
  let outputStep = ''
  const output = lineSplitter(line => onLine(line, !isHookStep(outputStep)))
  const lines = lineSplitter((line) => {
    const event = readsEvents
      ? progressEvent(line)
      : undefined
    if (event?.status === 'log') {
      if (event.label !== outputStep)
        output.end()
      outputStep = event.label
      output.push(event.text)
      return
    }
    output.end()
    if (event === undefined)
      onLine(line, true)
    else if (event.status === 'started')
      onLine(event.label, true)
  })
  return {
    push: lines.push,
    end: () => {
      lines.end()
      output.end()
    },
  }
}

/** How a run of a program other than wt went, from its exit code and the last line it printed on stderr. */
function programOutcomeOf<T>(code: number | null, lastLine: string, command: string): OperationOutcome<T> {
  return code === 0
    ? { status: 'completed', result: undefined as T }
    : {
        status: 'failed',
        error: new Error(lastLine === ''
          ? `${command} failed.`
          : lastLine),
      }
}

/** How a run of wt that has ended went, from its exit code and output. */
function outcomeOf<T>(code: number | null, stdout: string, lastLine: string, command: string): OperationOutcome<T> {
  if (code === 0) {
    const result = parseJson(stdout)
    return result === undefined
      ? {
          status: 'failed',
          error: new WtError('error', `${command} printed no JSON. Update wt.`),
        }
      : { status: 'completed', result: result as T }
  }
  const error = reportedError(stdout) ?? new WtError('error', lastLine === ''
    ? `${command} failed.`
    : lastLine)
  return { status: 'failed', error }
}

/**
 * Runs the wt commands that change an environment, such as `wt start`, and
 * the `docker compose` commands that change the project of a main checkout,
 * which wt does not manage. Each
 * one gets a cancellable progress notification that shows the step wt runs,
 * or the last line that Docker Compose printed during it, without the
 * drawing of a progress bar, which the notification's own bar replaces. A
 * hook's output is left out, so the notification keeps showing the hook. Every
 * line goes to the wt output as it is. The result or
 * the error comes from what wt prints on stdout. An error is shown with the
 * next steps that fit its code, such as Unlock, or else a button that opens
 * the output, and the environment is refreshed afterwards.
 * Cancelling ends wt, which stops cleanly. While an operation runs on an
 * environment, the views show it as busy, and no other operation on it starts.
 * wt changes both worktrees of a linked pair at once, so an operation on one
 * of them counts for the other too.
 */
export class Operations implements vscode.Disposable {
  private readonly running = new Map<string, RunningOperation>()
  private readonly changed = new vscode.EventEmitter<undefined>()
  private disposed = false
  /** Fires when an operation starts or ends. */
  readonly onDidChange = this.changed.event

  constructor(
    /** The wt executable, read for each operation. */
    private readonly executable: () => string,
    /** Refreshes an environment after an operation, and lists the environments, to find the worktree that is linked to one. */
    private readonly store: Pick<EnvironmentStore, 'refreshEnvironments' | 'list'>,
    private readonly log: vscode.LogOutputChannel,
    private readonly spawnProcess: SpawnOperation = spawnProgram,
  ) {}

  /** What this window is doing to an environment or to the worktree linked to it, such as "stopping", or undefined. */
  activity(repository: Repository, name: string): string | undefined {
    return this.runningFor(repository, name)?.request.activity
  }

  /**
   * Runs `wt <args> --format json` for the environment and resolves with how
   * it ended, once the environment and the worktree linked to it have been
   * refreshed. It shows errors
   * itself, so callers only handle what they need from the outcome.
   */
  async run<T>(request: OperationRequest): Promise<OperationOutcome<T>> {
    const key = keyOf(request.repository, request.name)
    const running = this.runningFor(request.repository, request.name)
    if (running !== undefined) {
      void vscode.window.showInformationMessage(`${running.request.title} is still in progress.`)
      return { status: 'busy' }
    }
    // wt changes the worktree linked to the environment too, which may be gone afterwards.
    const linked = request.name.startsWith(':')
      ? undefined
      : counterpart(this.store.list(), request.repository, request.name)
    let finish!: () => void
    const operation: RunningOperation = {
      request,
      stderr: '',
      done: new Promise<void>((resolve) => {
        finish = resolve
      }),
    }
    this.running.set(key, operation)
    this.changed.fire(undefined)
    try {
      const outcome = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: request.title,
        cancellable: true,
      }, async (progress, token) => this.execute<T>(operation, progress, token))
      if (!this.disposed) {
        const { find } = request
        if (find === undefined)
          this.report(operation, outcome, request)
        await Promise.all([
          this.store.refreshEnvironments(request.repository.commonDir, [request.name]),
          linked === undefined
            ? undefined
            : this.store.refreshEnvironments(linked.repository.commonDir, [linked.environment.name]),
        ])
        if (find !== undefined) {
          this.report(operation, outcome, {
            ...request,
            node: find(),
          })
        }
      }
      return outcome
    }
    finally {
      this.running.delete(key)
      finish()
      this.changed.fire(undefined)
    }
  }

  /**
   * Waits for the operation that this window runs on an environment, if any,
   * to end. Resolves with whether one ran.
   */
  async settled(repository: Repository, name: string) {
    const running = this.running.get(keyOf(repository, name))
    if (running === undefined)
      return false
    await running.done
    return true
  }

  /**
   * Writes an error that a command ran into outside an operation to the
   * output, and shows it like the error of an operation. An example is
   * `wt info` for a picker. `title` names what failed, such as
   * "Show Details of feature/login".
   */
  reportError(title: string, error: Error, context: ErrorContext = {}) {
    const failed = error instanceof WtError
      ? `${title} failed (${error.code})`
      : `${title} failed`
    this.log.error(`${failed}: ${error.message}`)
    void this.showError(error, context)
  }

  /**
   * Ends the running operations, so that wt stops them cleanly instead of
   * failing when the window has closed its output.
   */
  dispose() {
    this.disposed = true
    for (const { process } of this.running.values())
      process?.kill()
    this.changed.dispose()
  }

  /**
   * The operation that runs on an environment, or else on the worktree that
   * is linked to it, which wt changes too. The project of a main checkout
   * has no linked worktree.
   */
  private runningFor(repository: Repository, name: string) {
    const own = this.running.get(keyOf(repository, name))
    if (own !== undefined || name.startsWith(':'))
      return own
    const linked = counterpart(this.store.list(), repository, name)
    return linked === undefined
      ? undefined
      : this.running.get(keyOf(linked.repository, linked.environment.name))
  }

  private async execute<T>(operation: RunningOperation, progress: vscode.Progress<{ message?: string }>, token: vscode.CancellationToken) {
    const { args, repository, program } = operation.request
    const cwd = operation.request.cwd ?? repository.cwd
    const executable = program ?? this.executable()
    const command = [executable, ...args].join(' ')
    const fullArgs = program === undefined
      ? [...args, '--format', 'json']
      : args
    this.log.info(`${[executable, ...fullArgs].join(' ')} (in ${cwd})`)
    return new Promise<OperationOutcome<T>>((resolve) => {
      let child: OperationProcess
      try {
        child = this.spawnProcess(executable, fullArgs, cwd)
      }
      catch (error) {
        resolve({ status: 'failed', error: error as Error })
        return
      }
      operation.process = child
      let stdout = ''
      let lastLine = ''
      const onLine = (line: string, shows: boolean) => {
        const text = line.trimEnd()
        if (this.disposed || text.trim() === '')
          return
        lastLine = text.trim()
        this.log.info(text)
        const shown = progressText(lastLine)
        if (shows && shown !== '') {
          progress.report({
            message: shownStep(shown),
          })
        }
      }
      const lines = stderrReader(program === undefined, onLine)
      const cancellation = token.onCancellationRequested(() => child.kill())
      let settled = false
      const settle = (outcome: OperationOutcome<T>) => {
        if (settled)
          return
        settled = true
        cancellation.dispose()
        resolve(outcome)
      }
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        operation.stderr = (operation.stderr + chunk).slice(-stderrTail)
        lines.push(chunk)
      })
      child.on('error', error => settle({
        status: 'failed',
        error: program === undefined && (error.code === 'ENOENT' || error.code === 'EACCES')
          ? new WtNotFoundError(executable)
          : error,
      }))
      child.on('close', (code) => {
        lines.end()
        if (token.isCancellationRequested && code !== 0)
          settle({ status: 'cancelled' })
        else if (program === undefined)
          settle(outcomeOf<T>(code, stdout, lastLine, command))
        else
          settle(programOutcomeOf<T>(code, lastLine, command))
      })
    })
  }

  /**
   * Writes how the operation ended to the output, and shows an error with a
   * button that opens the output. wt prints its error on stderr too, which is
   * in the output already, so the error line names what failed and its code,
   * and adds the message only when wt did not print it, such as when wt
   * could not be started.
   */
  private report({ request, stderr }: RunningOperation, outcome: OperationOutcome<unknown>, context: ErrorContext) {
    if (outcome.status === 'cancelled') {
      this.log.info(`${request.title} was cancelled.`)
    }
    else if (outcome.status === 'failed') {
      const { error } = outcome
      const failed = error instanceof WtError
        ? `${request.title} failed (${error.code})`
        : `${request.title} failed`
      this.log.error(stderr.includes(error.message)
        ? `${failed}.`
        : `${failed}: ${error.message}`)
      void this.showError(error, context)
    }
  }

  /** The buttons of an error, with Show Output when the context asks for it. */
  private nextSteps(error: Error, context: ErrorContext): NextStep[] {
    const steps = this.nextStepsOf(error, context)
    return context.showOutput === true && !steps.some(({ title }) => title === showOutput)
      ? [
          ...steps,
          this.outputStep(),
        ]
      : steps
  }

  private outputStep(): NextStep {
    return {
      title: showOutput,
      run: () => this.log.show(),
    }
  }

  /**
   * The next steps that fit the code of an error, or Show Output. A step
   * that needs the environment, the repository, or a retry is only offered
   * when the context has it. Unlock gets the error, to show it again when
   * the lock it names is not the environment's.
   */
  private nextStepsOf(error: Error, { node, retry, repository = node?.repository, cwd }: ErrorContext): NextStep[] {
    const output = this.outputStep()
    const command = (title: string, id: string, ...args: unknown[]) => ({
      title,
      run: async () => vscode.commands.executeCommand(id, ...args),
    })
    const code = error instanceof WtError
      ? error.code
      : undefined
    if (node !== undefined && code === 'locked') {
      return [
        command(nextStepTitles.unlock, itemCommands.unlock, node, error),
        output,
      ]
    }
    // The same code covers several matching projects, which `up -d` cannot fix, so the output stays.
    if (repository !== undefined && code === 'no_compose_project') {
      return [
        command(nextStepTitles.startSource, internalCommands.startSourceProject, repository, cwd ?? repository.cwd),
        output,
      ]
    }
    if (node !== undefined && (code === 'not_ready' || code === 'setup_failed')) {
      const steps = [
        command(nextStepTitles.reset, itemCommands.reset, node),
        command(nextStepTitles.remove, itemCommands.remove, node),
      ]
      // The details show the error that setup stored, such as what a failed hook printed on stderr.
      return code === 'setup_failed'
        ? [
            ...steps,
            command(nextStepTitles.showDetails, itemCommands.showDetails, node),
          ]
        : steps
    }
    return code === 'changed' && retry !== undefined
      ? [
          { title: nextStepTitles.retry, run: retry },
        ]
      : [output]
  }

  /** Shows the error of an operation, or of another command that runs wt, with its next steps. */
  private async showError(error: Error, context: ErrorContext) {
    const steps = this.nextSteps(error, context)
    const choice = await vscode.window.showErrorMessage(error.message, ...steps.map(({ title }) => title))
    await steps.find(({ title }) => title === choice)?.run()
  }
}
