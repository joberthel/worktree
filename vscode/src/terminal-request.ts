/*
 * What the extension asks the process of a terminal to run. The extension
 * passes it as one base64 argument: VS Code replaces variables such as
 * `${file}` or `${env:HOME}` in the arguments and the environment of a
 * terminal, and base64 has no `$`, so a Compose command or a name reaches wt
 * exactly as it was given. Both dist/extension.js and dist/terminal.js bundle
 * this file, so it uses nothing but Node.js.
 */

import { Buffer } from 'node:buffer'

export interface TerminalRequest {
  /** The program and its arguments, such as wt and `['docker', 'feature/login', '--', 'ps']`. */
  command: string[]
  /** A file to create when the program has ended. It tells the extension to run the command again in a new terminal. */
  ended?: string
  /** Whether the terminal closes at once when the program exits with 0, as a shell does after `exit`. */
  closeOnSuccess?: boolean
}

export function encodeRequest(request: TerminalRequest) {
  return Buffer.from(JSON.stringify(request), 'utf8').toString('base64')
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

/** The request in an argument from encodeRequest, or undefined when the argument is not one. */
export function decodeRequest(argument: string | undefined): TerminalRequest | undefined {
  try {
    const { command, ended, closeOnSuccess } = JSON.parse(Buffer.from(argument ?? '', 'base64').toString('utf8')) as Partial<Record<keyof TerminalRequest, unknown>>
    if (!isStrings(command) || command.length === 0 || (ended !== undefined && typeof ended !== 'string') || (closeOnSuccess !== undefined && typeof closeOnSuccess !== 'boolean'))
      return undefined
    return { command, ended, closeOnSuccess }
  }
  catch {
    return undefined
  }
}
