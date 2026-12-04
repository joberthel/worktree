import { basename } from 'node:path'
import * as vscode from 'vscode'
import { contains } from './environments.js'

/** A wt command that creates, resets or removes an environment. */
export interface WtCommand {
  action: 'create' | 'reset' | 'rm'
  /** The environment it names. Only `wt reset` may leave it out, for the worktree it runs in. */
  name?: string
}

const actions = new Set(['create', 'reset', 'rm'])

/** The options of these commands that take a value as the next argument. */
const valueOptions = new Set(['--branch', '--from', '--format'])

/** Characters that make a command line more than one plain command, such as `&&`, a pipe, or a substitution. */
const shellSyntax = /[;&|<>`$()\\]/

/** The name of a program without its folder and a Windows extension, such as `wt` for `/usr/local/bin/wt`. */
function programName(path: string) {
  return basename(path).replace(/\.(?:exe|cmd|bat)$/i, '')
}

function unquote(token: string) {
  return /^(["']).+\1$/.test(token)
    ? token.slice(1, -1)
    : token
}

/**
 * The wt command of a command line, if it is a plain `wt create`, `wt reset`
 * or `wt rm` that changes an environment. Anything it cannot read for sure,
 * such as several commands, `--working-dir`, a dry run, or two names, gives
 * undefined. `programs` are the names wt can run as.
 */
export function parseWtCommand(line: string, programs: readonly string[]): WtCommand | undefined {
  if (shellSyntax.test(line))
    return undefined
  const [program = '', action = '', ...rest] = line.trim().split(/\s+/).map(unquote)
  if (!programs.includes(programName(program)) || !actions.has(action))
    return undefined
  const names: string[] = []
  for (let index = 0; index < rest.length; index++) {
    const token = rest[index]
    if (/^-w|^--working-dir|^--dry-run$/.test(token))
      return undefined
    if (valueOptions.has(token))
      index++
    else if (!token.startsWith('-'))
      names.push(token)
  }
  return names.length > 1
    ? undefined
    : {
        action: action as WtCommand['action'],
        name: names.at(0),
      }
}

/** A run of wt in a terminal of this window. */
interface Execution {
  /** The terminal it runs in. */
  terminal: vscode.Terminal
  command: WtCommand
  /** The folder the shell ran it in. */
  cwd: string
  started: number
  ended?: number
}

/** wt sets the start time of an operation a moment after the shell has started it, by its own clock. */
export const startTolerance = 5000

/** Ended runs are forgotten after this long. */
export const executionLifetime = 30 * 60 * 1000

/** What a terminal run must match. */
export interface TerminalMatch {
  action: WtCommand['action']
  /** The environment and its worktree, or null when it has none yet. */
  name: string
  path: string | null
  /** When wt started the operation, in milliseconds. */
  startedAt: number
  /** The folders a wt of the repository runs in: its workspace folders, its main worktree, and its environments. */
  folders: readonly string[]
}

/**
 * Remembers the wt commands that the terminals of this window run, through
 * shell integration. A terminal without it reports nothing, so an
 * operation that runs there counts as one started outside this window.
 */
export class TerminalRuns implements vscode.Disposable {
  private readonly executions = new Map<vscode.TerminalShellExecution, Execution>()
  private readonly subscriptions: vscode.Disposable[]

  constructor(
    /** The wt executable, as the `wt.path` setting names it. */
    private readonly executable: () => string,
    private readonly now: () => number = Date.now,
  ) {
    this.subscriptions = [
      vscode.window.onDidStartTerminalShellExecution(({ terminal, execution }) => this.started(terminal, execution)),
      vscode.window.onDidEndTerminalShellExecution(({ execution }) => {
        const known = this.executions.get(execution)
        if (known !== undefined)
          known.ended = this.now()
      }),
      // VS Code reports no end of a command whose terminal is closed while it runs.
      vscode.window.onDidCloseTerminal((closed) => {
        for (const [key, { terminal }] of this.executions) {
          if (terminal === closed)
            this.executions.delete(key)
        }
      }),
    ]
  }

  /**
   * Whether a terminal of this window ran the operation: a command for the
   * same action and environment, in a folder of the repository, that ran
   * when wt started the operation. `wt reset` without a name must run in
   * the worktree of the environment.
   */
  ran({ action, name, path, startedAt, folders }: TerminalMatch) {
    return [
      ...this.executions.values(),
    ].some(({ command, cwd, started, ended }) => command.action === action
      && (command.name === undefined
        ? path !== null && contains(path, cwd)
        : command.name === name)
      && folders.some(folder => contains(folder, cwd))
      && started - startTolerance <= startedAt
      && (ended === undefined || startedAt <= ended))
  }

  dispose() {
    for (const subscription of this.subscriptions)
      subscription.dispose()
    this.executions.clear()
  }

  /** Remembers a command that wt runs, unless shell integration only guessed its line or does not know its folder. */
  private started(terminal: vscode.Terminal, execution: vscode.TerminalShellExecution) {
    const { commandLine, cwd } = execution
    if (commandLine.confidence === vscode.TerminalShellExecutionCommandLineConfidence.Low || cwd?.scheme !== 'file')
      return
    const command = parseWtCommand(commandLine.value, [
      ...new Set([
        'wt',
        programName(this.executable()),
      ]),
    ])
    if (command === undefined)
      return
    const now = this.now()
    for (const [key, { ended }] of this.executions) {
      if (ended !== undefined && now - ended > executionLifetime)
        this.executions.delete(key)
    }
    this.executions.set(execution, {
      terminal,
      command,
      cwd: cwd.fsPath,
      started: now,
    })
  }
}
