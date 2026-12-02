#!/usr/bin/env node
import type { Command, Shell } from './cli-spec.js'
import type { ListFilter } from './list-filter.js'
import type { ConfirmationHandler } from './operations/confirmation.js'
import type { ProgressReporter } from './operations/progress.js'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { commandOptions, commands, extractWorkingDir, isCommand, parseOptions, shells, UsageError, workingDirectory } from './cli-spec.js'
import { complete, completionScripts, formatCompletion } from './completion.js'
import { listBranches } from './git/repository.js'
import { hasListFilter, matchesListFilter, parseListFilter } from './list-filter.js'
import { composeOperation, createEnvironment, inspectEnvironment, listEnvironmentNames, listEnvironments, removeEnvironment, resetEnvironment, resolveEnvironmentName, runningEnvironmentNames } from './operations/commands.js'
import { ProcessFailure, withOperationSignal } from './operations/process.js'
import { formatEnvironmentInfo } from './ui/environment-info.js'
import { formatEnvironmentTable } from './ui/environment-table.js'
import { formatStatus } from './ui/format-status.js'
import { environmentInfoJson, environmentListJson, formatJson } from './ui/json-output.js'
import { showOperation } from './ui/show-operation.js'

const description = 'Manage isolated Git worktrees with Docker Compose.'

/** Commands that run an operation and print its result. */
type OperationCommand = Exclude<Command, 'docker' | 'completion'>
type Format = 'text' | 'json'

/** What a command prints: `text` for people and `json` for `--format json`. */
interface CommandResult {
  text: string
  json: unknown
}

class Interrupted extends Error {
  constructor(readonly signal: 'SIGINT' | 'SIGTERM') {
    super(`Interrupted by ${signal}.`)
  }
}

function usage(command?: Command) {
  if (command !== undefined) {
    const { usage: args, summary, shared } = commands[command]
    const options = [
      ...commandOptions(command).map(([name, { value, description }]) => [
        value === undefined
          ? `--${name}`
          : `--${name} ${value}`,
        description,
      ]),
      ...(command === 'completion'
        ? []
        : [
            ['-w, --working-dir <dir>', 'Run as if wt was started in <dir>'],
          ]),
      ...(shared
        ? [
            ['--format <text|json>', 'Output format (default: text)'],
          ]
        : []),
    ]
    const width = Math.max(...options.map(([flags]) => flags.length))
    const optionList = options.length
      ? `\n\nOptions:\n${options.map(([flags, text]) => `  ${flags.padEnd(width)}  ${text}`).join('\n')}`
      : ''
    return `Usage: ${`wt ${command} ${args}`.trimEnd()}\n\n${summary}${optionList}`
  }
  const width = Math.max(...Object.keys(commands).map(name => name.length))
  const list = Object.entries(commands).map(([name, spec]) => `  ${name.padEnd(width)} ${spec.usage.padEnd(43)} ${spec.summary}`).join('\n')
  return `${description}\n\nUsage: wt [-w <dir>] <command>\n\n${list}\n\n  -w, --working-dir <dir>  Run as if wt was started in <dir>\n  --format <text|json>     Output format, for all commands except docker\n  -h, --help               Show help\n  -v, --version            Show the version`
}

/** Handles help and version, which need neither a command nor a repository. Returns whether it printed something. */
function printBuiltin(command: string | undefined, [topic]: string[]) {
  if (command === undefined || command === '' || command === '-h' || command === '--help') {
    process.stdout.write(`${usage()}\n`)
    return true
  }
  if (command === 'help') {
    if (topic !== undefined && !isCommand(topic))
      throw new UsageError(`Unknown command ${topic}. Run wt --help to see available commands.`)
    process.stdout.write(`${usage(topic)}\n`)
    return true
  }
  if (command === '-v' || command === '--version') {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
    process.stdout.write(`${pkg.version}\n`)
    return true
  }
  return false
}

/** How long completion waits for Docker before it offers every environment. */
const completionDockerTimeout = 1500

/** Answers the shell completion scripts. It prints nothing on failure, so a broken repository never garbles the prompt. */
async function printCompletion(words: string[]) {
  const completion = await complete(words, {
    environments: listEnvironmentNames,
    running: async cwd => runningEnvironmentNames(cwd, completionDockerTimeout),
    branches: listBranches,
  }).catch(() => undefined)
  if (completion !== undefined)
    process.stdout.write(formatCompletion(completion))
}

function printCompletionScript([shell, extra]: string[]) {
  if (extra !== undefined || !shells.includes(shell as Shell))
    throw new UsageError(usage('completion'))
  process.stdout.write(completionScripts[shell as Shell])
}

async function main(argv: string[], signal: AbortSignal, interrupt: () => void) {
  if (argv[0] === '__complete') {
    await printCompletion(argv[1] === '--'
      ? argv.slice(2)
      : argv.slice(1))
    return
  }
  const { rest, workingDir } = extractWorkingDir(argv[0] === '--'
    ? argv.slice(1)
    : argv)
  const [command, ...args] = rest
  if (printBuiltin(command, args))
    return
  if (!isCommand(command))
    throw new UsageError(`Unknown command ${command}. Run wt --help to see available commands.`)
  const action = command
  const separator = args.indexOf('--')
  const ownArgs = separator === -1
    ? args
    : args.slice(0, separator)
  if (ownArgs.includes('--help') || ownArgs.includes('-h')) {
    process.stdout.write(`${usage(action)}\n`)
    return
  }
  if (action === 'completion') {
    printCompletionScript(args)
    return
  }
  const cwd = await workingDirectory(workingDir)
  if (action === 'docker') {
    await dispatchDocker(args, cwd)
    return
  }
  const { format, filter, positionals, values } = parseCommandArgs(action, args)
  const result = await showOperation(`Running wt ${action}`, async (report, confirm) => withOperationSignal(signal, async () => runCommand(action, positionals, values, cwd, {
    filter,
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
function parseCommandArgs(action: OperationCommand, args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: parseOptions(action),
  })
  const [name, extra] = positionals
  if (extra !== undefined || (action === 'ls' && name !== undefined) || ((action === 'create' || action === 'rm') && !name))
    throw new UsageError(usage(action))
  const format = values.format ?? 'text'
  if (!isFormat(format))
    throw new UsageError(`Unknown format ${String(format)}. Use --format text or --format json.`)
  const filter = parseListFilter(Array.isArray(values.filter)
    ? values.filter as string[]
    : [])
  return { format, filter, positionals, values }
}

function isFormat(value: unknown): value is Format {
  return value === 'text' || value === 'json'
}

async function runCommand(
  action: OperationCommand,
  [name]: string[],
  values: Record<string, unknown>,
  cwd: string,
  { filter, report, confirm, signal }: { filter: ListFilter, report: ProgressReporter, confirm?: ConfirmationHandler, signal: AbortSignal },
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
    const states = (await listEnvironments(cwd)).filter(state => matchesListFilter(state, filter))
    return {
      text: states.length
        ? formatEnvironmentTable(states)
        : hasListFilter(filter)
          ? 'No managed worktrees match the filter.'
          : 'No managed worktrees. Create one with wt create <name>.',
      json: environmentListJson(states),
    }
  }
  const target = await resolveEnvironmentName(name, cwd)
  if (action === 'info') {
    const state = await inspectEnvironment(target, cwd)
    return {
      text: formatEnvironmentInfo(state),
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
