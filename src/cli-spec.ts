import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'

/*
 * The commands and options of the CLI. Help, argument parsing and shell
 * completion all read this table, so they cannot drift apart.
 */

type OptionType = 'string' | 'boolean'

interface CommandSpec {
  usage: string
  summary: string
  /** Options of this command, without the leading `--`. */
  options: Readonly<Record<string, OptionType>>
  /**
   * Whether the first positional argument names an existing environment, and
   * which ones completion offers: all of them, or only those whose services
   * run or do not run.
   */
  environment: false | 'any' | 'running' | 'stopped'
  /** Accepts `--format` and `-w`. */
  shared: boolean
}

export const commands = {
  create: {
    usage: '<name> [--branch <branch> | --from <ref>]',
    summary: 'Create an environment',
    options: { branch: 'string', from: 'string' },
    environment: false,
    shared: true,
  },
  ls: {
    usage: '',
    summary: 'List managed environments',
    options: {},
    environment: false,
    shared: true,
  },
  info: {
    usage: '[name]',
    summary: 'Show environment details',
    options: {},
    environment: 'any',
    shared: true,
  },
  start: {
    usage: '[name]',
    summary: 'Start services',
    options: {},
    environment: 'stopped',
    shared: true,
  },
  stop: {
    usage: '[name]',
    summary: 'Stop services',
    options: {},
    environment: 'running',
    shared: true,
  },
  restart: {
    usage: '[name]',
    summary: 'Restart services',
    options: {},
    environment: 'running',
    shared: true,
  },
  docker: {
    usage: '[name] -- <compose arguments...>',
    summary: 'Run a Compose command',
    options: {},
    environment: 'any',
    shared: false,
  },
  reset: {
    usage: '[name] [--force]',
    summary: 'Refresh files and volumes from the source',
    options: { force: 'boolean' },
    environment: 'any',
    shared: true,
  },
  rm: {
    usage: '<name> [--force]',
    summary: 'Remove an environment and keep its branch',
    options: { force: 'boolean' },
    environment: 'any',
    shared: true,
  },
  completion: {
    usage: '<zsh|bash>',
    summary: 'Print a shell completion script',
    options: {},
    environment: false,
    shared: false,
  },
} as const satisfies Record<string, CommandSpec>

export type Command = keyof typeof commands

export const shells = ['zsh', 'bash'] as const
export type Shell = typeof shells[number]

export function isCommand(value: string): value is Command {
  return Object.hasOwn(commands, value)
}

/** Options of a command as `parseArgs` expects them, including `--format` where it applies. */
export function parseOptions(command: Command) {
  const spec: CommandSpec = commands[command]
  return Object.fromEntries([
    ...Object.entries(spec.options),
    ...(spec.shared
      ? [
          ['format', 'string'] as const,
        ]
      : []),
  ].map(([name, type]) => [
    name,
    { type },
  ]))
}

export class UsageError extends Error {}

/**
 * Removes `-w`/`--working-dir` from the arguments. It may appear before or
 * after the command, but not after a `--` separator, which belongs to the
 * passed-through Compose arguments.
 */
export function extractWorkingDir(argv: string[]) {
  const rest: string[] = []
  let workingDir: string | undefined
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]
    if (token === '--') {
      rest.push(...argv.slice(index))
      break
    }
    if (token === '-w' || token === '--working-dir') {
      workingDir = argv[++index]
      if (workingDir === undefined || workingDir === '')
        throw new UsageError(`Option ${token} needs a directory.`)
    }
    else if (token.startsWith('--working-dir=')) {
      workingDir = token.slice('--working-dir='.length)
    }
    else if (token.startsWith('-w') && !token.startsWith('--')) {
      workingDir = token.slice(2)
    }
    else {
      rest.push(token)
    }
  }
  if (workingDir === '')
    throw new UsageError('Option --working-dir needs a directory.')
  return { rest, workingDir }
}

export async function workingDirectory(workingDir: string | undefined) {
  if (workingDir === undefined)
    return process.cwd()
  const path = resolve(workingDir)
  const info = await stat(path).catch(() => undefined)
  if (!info?.isDirectory())
    throw new Error(`Working directory ${workingDir} does not exist or is not a directory.`)
  return path
}
