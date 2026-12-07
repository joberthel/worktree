#!/usr/bin/env node
import type { Command, Format, Shell } from './cli-spec.js'
import type { ListFilter } from './list-filter.js'
import type { ConfirmationHandler, ConfirmationRequest } from './operations/confirmation.js'
import type { ProgressReporter } from './operations/progress.js'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { commands, extractWorkingDir, isCommand, isFormat, parseOptions, printsScript, requestedFormat, shells, UsageError, workingDirectory } from './cli-spec.js'
import { complete, completionScripts, formatCompletion } from './completion.js'
import { errorCode, WtError } from './errors.js'
import { listBranches, withRepositoryCache } from './git/repository.js'
import { helpJson, usage, version } from './help.js'
import { hasListFilter, matchesListFilter, parseListFilter } from './list-filter.js'
import { composeOperation, createEnvironment, environmentPath, inspectEnvironment, inspectMainCheckout, listEnvironmentNames, listEnvironments, removeEnvironment, resetEnvironment, resolveEnvironmentName, runningEnvironmentNames, unlockEnvironment } from './operations/commands.js'
import { formatDryRun, preview } from './operations/confirmation.js'
import { ProcessFailure, withOperationSignal } from './operations/process.js'
import { shellInitScripts } from './shell-init.js'
import { formatEnvironmentInfo, formatMainCheckout } from './ui/environment-info.js'
import { formatEnvironmentTable } from './ui/environment-table.js'
import { formatStatus } from './ui/format-status.js'
import { environmentInfoJson, environmentListJson, formatJson, mainCheckoutJson } from './ui/json-output.js'
import { showOperation } from './ui/show-operation.js'

/** Commands that print their own output, without the progress view of an operation. */
const directCommands = [
  'docker',
  'path',
  'cd',
  'completion',
  'shell-init',
] as const
type DirectCommand = typeof directCommands[number]

/** Commands that run an operation and print its result. */
type OperationCommand = Exclude<Command, DirectCommand>

function isDirect(command: Command): command is DirectCommand {
  return directCommands.includes(command as DirectCommand)
}

/** What a command prints: `text` for people and `json` for `--format json`. */
interface CommandResult {
  text: string
  json: unknown
}

class Interrupted extends WtError {
  constructor(readonly signal: 'SIGINT' | 'SIGTERM') {
    super('interrupted', `Interrupted by ${signal}.`)
  }
}

function unknownFormat(format: string) {
  return new UsageError(`Unknown format ${format}. Use text or json with --format or WT_FORMAT.`)
}

/** The validated format of help and version output. */
function helpFormat(args: string[]): Format {
  const format = requestedFormat(args) ?? 'text'
  if (!isFormat(format))
    throw unknownFormat(format)
  return format
}

/** The arguments without `--format` and its value, so that help finds its topic. */
function withoutFormat(args: string[]) {
  return args.filter((token, index) => token !== '--format' && args[index - 1] !== '--format' && !token.startsWith('--format='))
}

function printHelp(format: Format, command?: Command) {
  process.stdout.write(`${format === 'json'
    ? formatJson(helpJson(command))
    : usage(command)}\n`)
}

/** Handles help and version, which need neither a command nor a repository. Returns whether it printed something. */
function printBuiltin(command: string | undefined, args: string[]) {
  if (command === undefined || command === '' || command === '-h' || command === '--help') {
    printHelp(helpFormat(args))
    return true
  }
  if (command === 'help') {
    const [topic] = withoutFormat(args)
    if (topic !== undefined && !isCommand(topic))
      throw new UsageError(`Unknown command ${topic}. Run wt --help to see available commands.`)
    printHelp(helpFormat(args), topic)
    return true
  }
  if (command === '-v' || command === '--version') {
    process.stdout.write(`${helpFormat(args) === 'json'
      ? formatJson({
          version: version(),
        })
      : version()}\n`)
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

const scripts = {
  'completion': completionScripts,
  'shell-init': shellInitScripts,
}

function printScript(command: keyof typeof scripts, [shell, extra]: string[]) {
  if (extra !== undefined || !shells.includes(shell as Shell))
    throw new UsageError(usage(command))
  process.stdout.write(scripts[command][shell as Shell])
}

/** `wt cd` reaches the program only when the shell function from `wt shell-init` is not loaded. */
const cdNeedsShellFunction = 'wt cd needs the shell function from wt shell-init, because a program cannot change the directory of the shell that runs it. Add eval "$(wt shell-init zsh)" to ~/.zshrc or eval "$(wt shell-init bash)" to ~/.bashrc, or run cd "$(wt path <name>)".'

async function runDirect(action: DirectCommand, args: string[], workingDir: string | undefined) {
  if (printsScript(action)) {
    printScript(action, args)
    return
  }
  if (action === 'cd')
    throw new UsageError(cdNeedsShellFunction)
  const cwd = await workingDirectory(workingDir)
  if (action === 'docker')
    await dispatchDocker(args, cwd)
  else
    await printPath(args, cwd)
}

/**
 * The format of an error message. Errors are printed as JSON when the command
 * line or `WT_FORMAT` asks for JSON, except for commands without JSON output.
 */
let errorFormat = 'text' as Format

async function main(argv: string[], signal: AbortSignal, interrupt: () => void) {
  if (argv[0] === '__complete') {
    await printCompletion(argv[1] === '--'
      ? argv.slice(2)
      : argv.slice(1))
    return
  }
  const requested = requestedFormat(argv)
  if (requested !== undefined && isFormat(requested))
    errorFormat = requested
  const { rest, workingDir } = extractWorkingDir(argv[0] === '--'
    ? argv.slice(1)
    : argv)
  const [command, ...args] = rest
  if (isCommand(command) && !commands[command].shared)
    errorFormat = 'text'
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
    printHelp(helpFormat(ownArgs), action)
    return
  }
  if (isDirect(action)) {
    await runDirect(action, args, workingDir)
    return
  }
  const cwd = await workingDirectory(workingDir)
  const { format, filter, positionals, values } = parseCommandArgs(action, args)
  const result = await showOperation(`Running wt ${action}`, async (report, confirm) => withOperationSignal(signal, async () => runCommand(action, positionals, values, cwd, {
    format,
    filter,
    report,
    // Stop waiting for an answer when the command is interrupted.
    confirm: confirm && (async request => abortable(confirm(request), signal)),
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

/** Prints the path of a worktree. It reads only state files and Git, so it shows no progress. */
async function printPath(args: string[], cwd: string) {
  const { format, positionals: [name] } = parseCommandArgs('path', args)
  const target = await resolveEnvironmentName(name, cwd)
  const json = { name: target, path: await environmentPath(target, cwd) }
  process.stdout.write(`${renderResult({ text: json.path, json }, format)}\n`)
}

/** Parses and validates arguments before anything runs, so a usage error never leaves a half-done operation. */
function parseCommandArgs(action: OperationCommand | 'path', args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: parseOptions(action),
  })
  const [name, extra] = positionals
  // A <name> in the usage is required, except that --repository of wt unlock replaces it.
  const required = commands[action].usage.startsWith('<name>')
  if (extra !== undefined || (action === 'ls' && name !== undefined) || (required && Boolean(name) === (values.repository === true)))
    throw new UsageError(usage(action))
  const format = values.format ?? requestedFormat([]) ?? 'text'
  if (!isFormat(format))
    throw unknownFormat(String(format))
  if (values.main === true && name !== undefined)
    throw new UsageError('--main cannot be combined with a worktree name.')
  if (values.force === true && values['dry-run'] === true)
    throw new UsageError('--force and --dry-run cannot be used together.')
  const filter = parseListFilter(Array.isArray(values.filter)
    ? values.filter as string[]
    : [])
  return { format, filter, positionals, values }
}

/**
 * The JSON result of a command that changed an environment: its name, the
 * action, and the fields of `wt info`. When the environment cannot be
 * inspected afterwards, only `fallback` follows, so a change that succeeded
 * is never reported as a failure.
 */
async function changedJson(name: string, action: OperationCommand, cwd: string, fallback: Record<string, unknown> = {}) {
  const head = { name, action, completed: true }
  try {
    const { name: _name, ...info } = environmentInfoJson(await inspectEnvironment(name, cwd))
    return {
      ...head,
      ...info,
    }
  }
  catch {
    return {
      ...head,
      ...fallback,
    }
  }
}

async function runCommand(
  action: OperationCommand,
  [name]: string[],
  values: Record<string, unknown>,
  cwd: string,
  { format, filter, report, confirm }: { format: Format, filter: ListFilter, report: ProgressReporter, confirm?: ConfirmationHandler },
): Promise<CommandResult> {
  const describe = async (target: string, fallback?: Record<string, unknown>) => format === 'json'
    ? changedJson(target, action, cwd, fallback)
    : undefined
  if (action === 'create') {
    const options = { branch: values.branch as string | undefined, from: values.from as string | undefined }
    const result = await createEnvironment(name, options, cwd, report)
    return {
      text: formatStatus(`Created ${name} at ${result.path} (${result.projectName})`, 'success'),
      json: await describe(name, { path: result.path, projectName: result.projectName }),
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
  if (action === 'unlock')
    return unlock(name, values, cwd, confirm)
  if (action === 'info')
    return info(name, values, cwd)
  const target = await resolveEnvironmentName(name, cwd)
  if (action === 'rm' || action === 'reset') {
    const change = action === 'rm'
      ? removeEnvironment
      : resetEnvironment
    if (values['dry-run'] === true)
      return dryRun(target, action, await preview(async ask => change(target, cwd, false, ask, report)))
    const completed = await change(target, cwd, values.force === true, confirm, report)
    if (!completed) {
      return {
        text: action === 'rm'
          ? 'Removal cancelled'
          : 'Reset cancelled',
        json: { name: target, action, completed },
      }
    }
    return {
      text: formatStatus(`${action === 'rm'
        ? 'Removed'
        : 'Reset'} ${target}`, 'success'),
      json: action === 'rm'
        ? { name: target, action, completed }
        : await describe(target),
    }
  }
  await composeOperation(target, action, [], cwd, report)
  return {
    text: formatStatus(`${{ start: 'Started', stop: 'Stopped', restart: 'Restarted' }[action]} ${target}`, 'success'),
    json: await describe(target),
  }
}

/** Shows environment `name`, the one around the current directory, or with `--main` the main checkout. */
async function info(name: string | undefined, values: Record<string, unknown>, cwd: string): Promise<CommandResult> {
  if (values.main === true) {
    const main = await inspectMainCheckout(cwd)
    return {
      text: formatMainCheckout(main),
      json: mainCheckoutJson(main),
    }
  }
  const state = await inspectEnvironment(await resolveEnvironmentName(name, cwd), cwd)
  return {
    text: formatEnvironmentInfo(state),
    json: environmentInfoJson(state),
  }
}

/** Removes the lock of worktree `name`, or the repository lock for `--repository`, which comes without a name. */
async function unlock(name: string | undefined, values: Record<string, unknown>, cwd: string, confirm?: ConfirmationHandler): Promise<CommandResult> {
  if (values['dry-run'] === true)
    return dryRun(name, 'unlock', await preview(async ask => unlockEnvironment(name, cwd, false, ask)))
  const completed = await unlockEnvironment(name, cwd, values.force === true, confirm)
  return {
    text: completed
      ? formatStatus(`Unlocked ${name ?? 'worktree operations'}`, 'success')
      : 'Unlock cancelled',
    json: { name: name ?? null, action: 'unlock', completed },
  }
}

function dryRun(name: string | undefined, action: 'rm' | 'reset' | 'unlock', { title, details, note }: ConfirmationRequest): CommandResult {
  return {
    text: formatDryRun({ title, details, note, action }),
    json: {
      name: name ?? null,
      action,
      completed: false,
      dryRun: true,
      plan: { title, details, note },
    },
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
  await withOperationSignal(controller.signal, async () => withRepositoryCache(async () => main(process.argv.slice(2), controller.signal, interrupt)))
}
catch (error) {
  const reason: unknown = controller.signal.aborted ? controller.signal.reason : error
  const code = errorCode(reason)
  process.exitCode = reason instanceof Interrupted
    ? reason.signal === 'SIGINT'
      ? 130
      : 143
    : code === 'usage'
      ? 2
      : 1
  const message = reason instanceof Error
    ? reason.message
    : String(reason)
  if (errorFormat === 'json') {
    process.stdout.write(`${formatJson({
      error: { code, message },
    })}\n`)
  }
  process.stderr.write(`${formatStatus(message, 'error')}\n`)
}
finally {
  process.off('SIGINT', interrupt)
  process.off('SIGTERM', terminate)
}
