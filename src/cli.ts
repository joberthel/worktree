#!/usr/bin/env node
import type { ConfirmationHandler } from './operations/confirmation.js'
import type { ProgressReporter } from './operations/progress.js'
import { readFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { composeOperation, createEnvironment, inspectEnvironment, listEnvironments, removeEnvironment, resetEnvironment, resolveEnvironmentName } from './operations/commands.js'
import { ProcessFailure, withOperationSignal } from './operations/process.js'
import { formatEnvironmentTable } from './ui/environment-table.js'
import { formatStatus } from './ui/format-status.js'
import { environmentInfoJson, environmentListJson, formatJson } from './ui/json-output.js'
import { showOperation } from './ui/show-operation.js'

const description = 'Manage isolated Git worktrees with Docker Compose.'
const help = {
  create: ['<name> [--branch <branch> | --from <ref>]', 'Create an environment'],
  ls: ['', 'List managed environments'],
  info: ['[name]', 'Show environment details'],
  start: ['[name]', 'Start services'],
  stop: ['[name]', 'Stop services'],
  restart: ['[name]', 'Restart services'],
  docker: ['[name] -- <compose arguments...>', 'Run a Compose command'],
  reset: ['[name] [--force]', 'Refresh files and volumes from the source'],
  rm: ['<name> [--force]', 'Remove an environment and keep its branch'],
} as const

type Command = keyof typeof help
type Format = 'text' | 'json'

/** What a command prints: `text` for people and `json` for `--format json`. */
interface CommandResult {
  text: string
  json: unknown
}

class UsageError extends Error {}
class Interrupted extends Error {
  constructor(readonly signal: 'SIGINT' | 'SIGTERM') {
    super(`Interrupted by ${signal}.`)
  }
}

function usage(command?: Command) {
  if (command !== undefined) {
    const [args, details] = help[command]
    const options = command === 'docker'
      ? ''
      : '\n  --format <text|json>     Output format (default: text)'
    return `Usage: ${`wt ${command} ${args}`.trimEnd()}\n\n${details}\n\nOptions:\n  -w, --working-dir <dir>  Run as if wt was started in <dir>${options}`
  }
  const commands = Object.entries(help).map(([name, [args, details]]) => `  ${name.padEnd(8)} ${args.padEnd(43)} ${details}`).join('\n')
  return `${description}\n\nUsage: wt [-w <dir>] <command>\n\n${commands}\n\n  -w, --working-dir <dir>  Run as if wt was started in <dir>\n  --format <text|json>     Output format, for all commands except docker\n  -h, --help               Show help\n  -v, --version            Show the version`
}

function formatInfo(state: Awaited<ReturnType<typeof inspectEnvironment>>) {
  return [
    `Worktree: ${state.name}`,
    `Branch:   ${state.branch || '(detached)'}`,
    `Status:   ${state.status}`,
    `Path:     ${state.path}`,
    ...('host' in state
      ? [`Host:     ${state.host.name} (${state.host.path})`]
      : []),
    `Compose:  ${state.projectName}`,
    ...(state.error !== undefined
      ? [`Error:    ${state.error}`]
      : []),
    `Containers: ${state.containers.length ? '' : 'none'}`,
    ...state.containers.map(container => `  ${container}`),
    `Volumes: ${Object.keys(state.volumes).length
      ? ''
      : 'none'}`,
    ...Object.entries(state.volumes).map(([logical, volume]) => `  ${logical} → ${volume}`),
  ].join('\n')
}

/**
 * Removes `-w`/`--working-dir` from the arguments. It may appear before or
 * after the command, but not after a `--` separator, which belongs to the
 * passed-through Compose arguments.
 */
function extractWorkingDir(argv: string[]) {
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

async function workingDirectory(workingDir: string | undefined) {
  if (workingDir === undefined)
    return process.cwd()
  const path = resolve(workingDir)
  const info = await stat(path).catch(() => undefined)
  if (!info?.isDirectory())
    throw new Error(`Working directory ${workingDir} does not exist or is not a directory.`)
  return path
}

async function main(argv: string[], signal: AbortSignal, interrupt: () => void) {
  const { rest, workingDir } = extractWorkingDir(argv[0] === '--'
    ? argv.slice(1)
    : argv)
  const [command, ...args] = rest
  if (!command || command === '-h' || command === '--help') {
    process.stdout.write(`${usage()}\n`)
    return
  }
  if (command === 'help') {
    const [topic] = args
    if (topic !== undefined && !Object.hasOwn(help, topic))
      throw new UsageError(`Unknown command ${topic}. Run wt --help to see available commands.`)
    process.stdout.write(`${usage(topic as Command | undefined)}\n`)
    return
  }
  if (command === '-v' || command === '--version') {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
    process.stdout.write(`${pkg.version}\n`)
    return
  }
  if (!Object.hasOwn(help, command))
    throw new UsageError(`Unknown command ${command}. Run wt --help to see available commands.`)
  const action = command as Command
  const separator = args.indexOf('--')
  const ownArgs = separator === -1
    ? args
    : args.slice(0, separator)
  if (ownArgs.includes('--help') || ownArgs.includes('-h')) {
    process.stdout.write(`${usage(action)}\n`)
    return
  }
  const cwd = await workingDirectory(workingDir)
  if (action === 'docker') {
    await dispatchDocker(args, cwd)
    return
  }
  const { format, positionals, values } = parseCommandArgs(action, args)
  const result = await showOperation(`Running wt ${action}`, async (report, confirm) => withOperationSignal(signal, async () => runCommand(action, positionals, values, cwd, {
    report,
    confirm,
    signal,
  })), interrupt)
  signal.throwIfAborted()
  process.stdout.write(`${renderResult(result, format)}\n`)
}

function renderResult(result: CommandResult, format: Format) {
  return format === 'json'
    ? formatJson(result.json)
    : result.text
}

async function dispatchDocker(args: string[], cwd: string) {
  const separator = args.indexOf('--')
  if ((separator !== 0 && separator !== 1) || args.length <= separator + 1 || (separator === 1 && !args[0]))
    throw new UsageError(usage('docker'))
  const name = await resolveEnvironmentName(separator === 1
    ? args[0]
    : undefined, cwd)
  try {
    await composeOperation(name, 'docker', args.slice(separator + 1), cwd)
  }
  catch (error) {
    if (!(error instanceof ProcessFailure))
      throw error
    process.exitCode = error.exitCode
  }
}

/** Parses and validates arguments before anything runs, so a usage error never leaves a half-done operation. */
function parseCommandArgs(action: Exclude<Command, 'docker'>, args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      format: { type: 'string' },
      ...(action === 'create'
        ? {
            branch: { type: 'string' },
            from: { type: 'string' },
          }
        : action === 'reset' || action === 'rm'
          ? {
              force: { type: 'boolean' },
            }
          : {}),
    },
  })
  const [name, extra] = positionals
  if (extra !== undefined || (action === 'ls' && name !== undefined) || ((action === 'create' || action === 'rm') && !name))
    throw new UsageError(usage(action))
  const format = values.format ?? 'text'
  if (!isFormat(format))
    throw new UsageError(`Unknown format ${format}. Use --format text or --format json.`)
  return { format, positionals, values }
}

function isFormat(value: string): value is Format {
  return value === 'text' || value === 'json'
}

async function runCommand(
  action: Exclude<Command, 'docker'>,
  [name]: string[],
  values: Record<string, unknown>,
  cwd: string,
  { report, confirm, signal }: { report: ProgressReporter, confirm?: ConfirmationHandler, signal: AbortSignal },
): Promise<CommandResult> {
  if (action === 'create') {
    const options = { branch: values.branch as string | undefined, from: values.from as string | undefined }
    const result = await createEnvironment(name, options, cwd, report)
    return {
      text: formatStatus(`Created ${name} at ${result.path} (${result.projectName})`, 'success'),
      json: {
        name,
        action,
        completed: true,
        path: result.path,
        projectName: result.projectName,
      },
    }
  }
  if (action === 'ls') {
    const states = await listEnvironments(cwd)
    return {
      text: states.length
        ? formatEnvironmentTable(states)
        : 'No managed worktrees. Create one with wt create <name>.',
      json: environmentListJson(states),
    }
  }
  const target = await resolveEnvironmentName(name, cwd)
  if (action === 'info') {
    const state = await inspectEnvironment(target, cwd)
    return {
      text: formatInfo(state),
      json: environmentInfoJson(state),
    }
  }
  if (action === 'rm' || action === 'reset') {
    const confirmUntilInterrupted: ConfirmationHandler | undefined = confirm
      ? async request => abortable(confirm(request), signal)
      : undefined
    const change = action === 'rm'
      ? removeEnvironment
      : resetEnvironment
    const completed = await change(target, cwd, values.force === true, confirmUntilInterrupted, report)
    const json = { name: target, action, completed }
    if (!completed) {
      return {
        text: action === 'rm'
          ? 'Removal cancelled'
          : 'Reset cancelled',
        json,
      }
    }
    return {
      text: formatStatus(`${action === 'rm'
        ? 'Removed'
        : 'Reset'} ${target}`, 'success'),
      json,
    }
  }
  await composeOperation(target, action, [], cwd, report)
  return {
    text: formatStatus(`${{ start: 'Started', stop: 'Stopped', restart: 'Restarted' }[action]} ${target}`, 'success'),
    json: { name: target, action, completed: true },
  }
}

async function abortable<T>(work: Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted()
  let abort: () => void
  const interruption = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([work, interruption])
  }
  finally {
    signal.removeEventListener('abort', abort!)
  }
}

const controller = new AbortController()
const interrupt = () => controller.abort(new Interrupted('SIGINT'))
const terminate = () => controller.abort(new Interrupted('SIGTERM'))
process.on('SIGINT', interrupt)
process.on('SIGTERM', terminate)
process.stdout.on('error', (error) => {
  if ((error as NodeJS.ErrnoException).code !== 'EPIPE')
    throw error
})
try {
  await withOperationSignal(controller.signal, async () => main(process.argv.slice(2), controller.signal, interrupt))
}
catch (error) {
  const reason = controller.signal.aborted ? controller.signal.reason as Interrupted : error
  process.exitCode = reason instanceof Interrupted
    ? reason.signal === 'SIGINT'
      ? 130
      : 143
    : reason instanceof UsageError || (reason as NodeJS.ErrnoException)?.code?.startsWith('ERR_PARSE_ARGS')
      ? 2
      : 1
  process.stderr.write(`${formatStatus(reason instanceof Error
    ? reason.message
    : String(reason), 'error')}\n`)
}
finally {
  process.off('SIGINT', interrupt)
  process.off('SIGTERM', terminate)
}
