import type { Repository } from './repositories.js'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import * as vscode from 'vscode'
import { encodeRequest } from './terminal-request.js'

/** A wt command that runs in a terminal of its own, such as `wt docker feature/login -- logs`. */
export interface TerminalCommand {
  /** The repository of the environment. wt runs in its folder. */
  repository: Repository
  /** The program to run instead of wt, such as `docker`. */
  program?: string
  /** The folder to run in instead of the repository's. */
  cwd?: string
  /** The arguments of wt, such as `['docker', 'feature/login', '--', 'ps']`. No shell ever sees them. */
  args: readonly string[]
  /** The name of the terminal, such as "Logs: app (feature/login)". */
  name: string
  /** The codicon of the terminal. */
  icon: string
  /** Whether the terminal takes the focus, for a command that reads input. */
  focus: boolean
  /**
   * Whether the command opens a shell. Like VS Code's New Terminal, each
   * shell gets a new terminal, which closes at once when wt exits with 0, as
   * after `exit`.
   */
  shell: boolean
}

interface OpenTerminal {
  terminal: vscode.Terminal
  /** The file that the terminal process creates when wt has ended. */
  ended: string
}

/**
 * Runs wt commands in terminals. The process of each terminal is
 * dist/terminal.js (see terminal-process.ts), which runs wt without a shell
 * and keeps the terminal open after wt has ended. A command other than a
 * shell has one terminal per repository: while wt still runs in it, running
 * the command again shows it; once wt has ended, the command runs again in a
 * new terminal that replaces it. It works synchronously, so that two clicks
 * in a row cannot open two terminals.
 */
export class EnvironmentTerminals implements vscode.Disposable {
  private readonly terminals = new Map<string, OpenTerminal>()
  /** The directory of the files that tell that wt has ended. It is created for the first terminal. */
  private directory?: string
  private readonly subscription: vscode.Disposable

  constructor(
    /** The wt executable, read for each command. */
    private readonly executable: () => string,
    /** The path of dist/terminal.js. */
    private readonly script: string,
    /** The Node.js that runs it: VS Code's own, which the extension host runs with. */
    private readonly node: string = process.execPath,
  ) {
    this.subscription = vscode.window.onDidCloseTerminal(terminal => this.forget(terminal))
  }

  run(command: TerminalCommand) {
    if (command.shell) {
      this.open(command, undefined).show(!command.focus)
      return
    }
    const key = JSON.stringify([
      command.repository.commonDir,
      command.program,
      command.cwd,
      ...command.args,
    ])
    const open = this.terminals.get(key)
    if (open !== undefined && open.terminal.exitStatus === undefined && !existsSync(open.ended)) {
      open.terminal.show(!command.focus)
      return
    }
    if (open !== undefined) {
      this.remove(key, open)
      open.terminal.dispose()
    }
    const ended = join(this.endedDirectory(), randomUUID())
    const terminal = this.open(command, ended)
    this.terminals.set(key, { terminal, ended })
    terminal.show(!command.focus)
  }

  /** Forgets the terminals, which stay open, and removes the files that tell that wt has ended. */
  dispose() {
    this.subscription.dispose()
    this.terminals.clear()
    if (this.directory !== undefined)
      rmSync(this.directory, { recursive: true, force: true })
  }

  /**
   * Opens a terminal whose process runs the command. Everything it runs goes
   * in one encoded argument, because VS Code replaces variables such as
   * `${file}` in the arguments and the environment of a terminal.
   */
  private open(command: TerminalCommand, ended: string | undefined) {
    return vscode.window.createTerminal({
      name: command.name,
      shellPath: this.node,
      shellArgs: [
        this.script,
        encodeRequest({
          command: [
            command.program ?? this.executable(),
            ...command.args,
          ],
          ended,
          closeOnSuccess: command.shell,
        }),
      ],
      cwd: command.cwd ?? command.repository.cwd,
      env: { ELECTRON_RUN_AS_NODE: '1' },
      iconPath: new vscode.ThemeIcon(command.icon),
      // The process cannot outlive a reload, so the terminal is not restored.
      isTransient: true,
    })
  }

  /**
   * The directory for the files that tell that wt has ended. The system can
   * remove an old directory in the temporary folder, so a new one takes its
   * place. The old path is not created again, because another user could
   * have taken it in a shared temporary folder. For the same reason, a path
   * that is no longer a directory of this user is not used.
   */
  private endedDirectory() {
    if (this.directory === undefined || !isOwnDirectory(this.directory))
      this.directory = mkdtempSync(join(tmpdir(), 'wt-vscode-'))
    return this.directory
  }

  private forget(terminal: vscode.Terminal) {
    for (const [key, open] of this.terminals) {
      if (open.terminal === terminal)
        this.remove(key, open)
    }
  }

  private remove(key: string, { ended }: OpenTerminal) {
    this.terminals.delete(key)
    rmSync(ended, { force: true })
  }
}

/** Whether the path is a directory, not a link, that belongs to this user. */
export function isOwnDirectory(path: string, uid = process.getuid?.()) {
  try {
    const stats = lstatSync(path)
    return stats.isDirectory() && (uid === undefined || stats.uid === uid)
  }
  catch {
    return false
  }
}
