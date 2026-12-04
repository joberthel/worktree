/*
 * The process of the terminals that the Worktrees view opens, such as the one
 * of Show Logs. esbuild bundles it as dist/terminal.js, and it runs with the
 * Node.js of VS Code's extension host, so it uses nothing but Node.js.
 *
 * It runs wt without a shell, with the terminal as wt's input and output.
 * VS Code closes a terminal that an extension created as soon as its process
 * exits, and reports an exit code other than 0 as an error: the output of
 * `wt docker <name> -- ps` would vanish, and stopping logs with Ctrl+C would
 * show an error. So this process stays after wt has ended. It creates a file
 * that tells the extension that wt has ended, says how wt ended, and exits
 * when a key is pressed, which closes the terminal. A shell closes its
 * terminal at once when it exits with 0, as after `exit`.
 */

import type { ChildProcess } from 'node:child_process'
import type { ReadStream } from 'node:tty'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import process from 'node:process'
import { decodeRequest } from './terminal-request.js'

/** What the terminal process uses of Node.js, so that tests can replace it. */
export interface TerminalHost {
  /** Starts a program that reads from and writes to the terminal. */
  spawn: (file: string, args: readonly string[]) => Pick<ChildProcess, 'once'>
  /** Keeps this process running when Ctrl+C or Ctrl+\ end wt. */
  ignoreInterrupts: () => void
  write: (text: string) => void
  /** Creates an empty file. A failure is ignored, because only the extension reads the file. */
  touch: (path: string) => void
  /** Puts the terminal in raw mode and drops the keys that arrive in a short while, such as those typed while wt ran. */
  discardInput: () => Promise<void>
  /** Resolves when a key is pressed, or right away without a terminal to read from. */
  waitForKey: () => Promise<void>
  exit: (code: number) => void
}

/** The parts of the terminal's input that the terminal process uses. */
type Input = Pick<ReadStream, 'isTTY' | 'setRawMode' | 'on' | 'off' | 'once'>

/** How long the keys that arrive after wt has ended are dropped, in milliseconds. */
export const discardDelay = 100

/**
 * Puts `stdin` in raw mode, so that any key counts, not only Enter, and drops
 * what arrives within `delay` milliseconds. A line typed while wt ran waits
 * in the terminal until then, and would otherwise close the terminal before
 * anyone read it.
 */
export async function discardInput(stdin: Input, delay = discardDelay) {
  if (!stdin.isTTY)
    return
  stdin.setRawMode(true)
  const drop = () => {}
  // A data listener makes the stream read.
  stdin.on('data', drop)
  await new Promise(resolve => setTimeout(resolve, delay))
  stdin.off('data', drop)
}

/** Waits for a key on `stdin`, which discardInput has put in raw mode. */
export async function waitForKey(stdin: Input) {
  if (!stdin.isTTY)
    return
  await new Promise<void>((resolve) => {
    stdin.once('data', () => resolve())
  })
}

/**
 * The host of the terminal process. It reads the terminal only after wt has
 * ended, so that until then every key goes to wt and the programs it runs.
 */
export const nodeHost: TerminalHost = {
  spawn: (file, args) => {
    // The variable makes VS Code's executable run as Node.js. wt does not need it.
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    return spawn(file, [...args], { stdio: 'inherit', env })
  },
  ignoreInterrupts: () => {
    for (const signal of ['SIGINT', 'SIGQUIT'] as const)
      process.on(signal, () => {})
  },
  write: (text) => {
    process.stdout.write(text)
  },
  touch: (path) => {
    try {
      // `wx` never follows a link or opens a file that is there already.
      writeFileSync(path, '', { flag: 'wx' })
    }
    catch {}
  },
  discardInput: async () => discardInput(process.stdin),
  waitForKey: async () => waitForKey(process.stdin),
  exit: (code) => {
    process.exit(code)
  },
}

/** Marks the lines of this process, as VS Code marks those of its tasks. */
const mark = '\u001B[0m\u001B[7m * \u001B[0m '

/** How wt ended. */
function ending(code: number | null, signal: NodeJS.Signals | null) {
  if (signal !== null)
    return `wt was ended by ${signal}.`
  return code === 0
    ? 'wt exited.'
    : `wt exited with code ${code}.`
}

/** Why wt could not be started. */
function failure(executable: string, error: NodeJS.ErrnoException) {
  return error.code === 'ENOENT' || error.code === 'EACCES'
    ? `Could not run ${executable}. Install wt or set the wt.path setting.`
    : `Could not run ${executable}: ${error.message}`
}

/** Says why the process ended, and exits once a key that was pressed after that arrives. */
async function finish(host: TerminalHost, message: string) {
  host.write(`\r\n${mark}${message}`)
  await host.discardInput()
  host.write(`\r\n${mark}Press any key to close the terminal.`)
  await host.waitForKey()
  host.exit(0)
}

/** Runs the request that the extension encoded in the first argument, with the terminal as the program's input and output. */
export function runInTerminal([argument]: readonly string[], host: TerminalHost = nodeHost) {
  const request = decodeRequest(argument)
  if (request === undefined) {
    void finish(host, 'The terminal got no command to run. Report this as a bug of the wt extension.')
    return
  }
  const [executable, ...args] = request.command
  host.ignoreInterrupts()
  let ended = false
  const end = (message: string, success: boolean) => {
    if (ended)
      return
    ended = true
    if (request.ended !== undefined)
      host.touch(request.ended)
    if (success && request.closeOnSuccess === true)
      host.exit(0)
    else
      void finish(host, message)
  }
  const child = host.spawn(executable, args)
  child.once('error', (error: NodeJS.ErrnoException) => end(failure(executable, error), false))
  child.once('exit', (code: number | null, signal: NodeJS.Signals | null) => end(ending(code, signal), code === 0))
}
