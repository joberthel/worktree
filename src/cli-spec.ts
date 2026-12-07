import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'
import { UsageError } from './errors.js'

/*
 * The commands and options of the CLI. Help, argument parsing and shell
 * completion all read this table, so they cannot drift apart.
 */

/** `strings` is a string option that may be repeated. */
type OptionType = 'string' | 'strings' | 'boolean'

interface OptionSpec {
  type: OptionType
  /** Placeholder for the value in help, such as `<branch>`. */
  value?: string
  /** One line for help and shell completion. */
  description: string
}

const force = {
  type: 'boolean',
  description: 'Skip the confirmation',
} as const satisfies OptionSpec

const dryRun = {
  type: 'boolean',
  description: 'Show what would change, without changing anything',
} as const satisfies OptionSpec

interface CommandSpec {
  usage: string
  summary: string
  /** Options of this command, without the leading `--`. */
  options: Readonly<Record<string, OptionSpec>>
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
  'create': {
    usage: '<name> [--branch <branch> | --from <ref>]',
    summary: 'Create an environment',
    options: {
      branch: { type: 'string', value: '<branch>', description: 'Check out an existing local or remote branch' },
      from: { type: 'string', value: '<ref>', description: 'Create the new branch from this ref (default: HEAD)' },
    },
    environment: false,
    shared: true,
  },
  'ls': {
    usage: '[--filter <key=value>...]',
    summary: 'List managed environments',
    options: {
      filter: { type: 'strings', value: '<key=value>', description: 'Show only environments matching name=, branch= or state=; repeatable' },
    },
    environment: false,
    shared: true,
  },
  'info': {
    usage: '[name | --main]',
    summary: 'Show environment details',
    options: {
      main: { type: 'boolean', description: 'Show the main checkout and its Compose project instead' },
    },
    environment: 'any',
    shared: true,
  },
  'path': {
    usage: '[name]',
    summary: 'Print the worktree path',
    options: {},
    environment: 'any',
    shared: true,
  },
  'cd': {
    usage: '[name]',
    summary: 'Change to the worktree directory (needs wt shell-init)',
    options: {},
    environment: 'any',
    shared: false,
  },
  'start': {
    usage: '[name]',
    summary: 'Start services',
    options: {},
    environment: 'stopped',
    shared: true,
  },
  'stop': {
    usage: '[name]',
    summary: 'Stop services',
    options: {},
    environment: 'running',
    shared: true,
  },
  'restart': {
    usage: '[name]',
    summary: 'Restart services',
    options: {},
    environment: 'running',
    shared: true,
  },
  'docker': {
    usage: '[name] -- <compose arguments...>',
    summary: 'Run a Compose command',
    options: {},
    environment: 'any',
    shared: false,
  },
  'reset': {
    usage: '[name] [--force | --dry-run]',
    summary: 'Refresh files and volumes from the source',
    options: { force, 'dry-run': dryRun },
    environment: 'any',
    shared: true,
  },
  'rm': {
    usage: '<name> [--force | --dry-run]',
    summary: 'Remove an environment and keep its branch',
    options: { force, 'dry-run': dryRun },
    environment: 'any',
    shared: true,
  },
  'unlock': {
    usage: '<name> | --repository [--force | --dry-run]',
    summary: 'Remove a lock that a killed command left behind',
    options: {
      'repository': { type: 'boolean', description: 'Remove the repository lock instead of a worktree lock' },
      force,
      'dry-run': dryRun,
    },
    environment: 'any',
    shared: true,
  },
  'completion': {
    usage: '<zsh|bash>',
    summary: 'Print a shell completion script',
    options: {},
    environment: false,
    shared: false,
  },
  'shell-init': {
    usage: '<zsh|bash>',
    summary: 'Print the shell function for wt cd',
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

/**
 * Whether the command prints a script for the shell named by its argument.
 * Such commands need no repository, so `-w` does not apply to them.
 */
export function printsScript(command: Command): command is 'completion' | 'shell-init' {
  return command === 'completion' || command === 'shell-init'
}

/** Options of a command without the shared ones, as name and spec. */
export function commandOptions(command: Command) {
  const spec: CommandSpec = commands[command]
  return Object.entries(spec.options)
}

/** Options of a command as `parseArgs` expects them, including `--format` where it applies. */
export function parseOptions(command: Command) {
  const spec: CommandSpec = commands[command]
  return Object.fromEntries([
    ...commandOptions(command).map(([name, { type }]) => [name, type] as const),
    ...(spec.shared
      ? [
          ['format', 'string'] as const,
        ]
      : []),
  ].map(([name, type]) => [
    name,
    type === 'strings'
      ? { type: 'string' as const, multiple: true }
      : { type },
  ]))
}

export { UsageError } from './errors.js'

export const formats = ['text', 'json'] as const
export type Format = typeof formats[number]

export function isFormat(value: unknown): value is Format {
  return formats.includes(value as Format)
}

/**
 * The output format asked for: the last `--format` before any `--`
 * separator, or else the `WT_FORMAT` environment variable. It is not
 * validated, so help and errors can use it before the arguments are parsed.
 */
export function requestedFormat(args: string[], env: NodeJS.ProcessEnv = process.env): string | undefined {
  let format: string | undefined
  for (let index = 0; index < args.length; index++) {
    const token = args[index]
    if (token === '--')
      break
    if (token === '--format')
      format = args[++index]
    else if (token.startsWith('--format='))
      format = token.slice('--format='.length)
  }
  return format ?? (env.WT_FORMAT === ''
    ? undefined
    : env.WT_FORMAT)
}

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
