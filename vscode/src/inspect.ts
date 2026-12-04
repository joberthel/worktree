import type { Container, EnvironmentInfo } from './cli.js'
import type { ChooseEnvironment } from './commands.js'
import type { ComposeTarget, ListedContainer } from './details.js'
import type { InfoDocuments } from './info-documents.js'
import type { ErrorContext } from './operations.js'
import type { Repository } from './repositories.js'
import type { InfoResult } from './store.js'
import type { EnvironmentTerminals } from './terminals.js'
import type { EnvironmentNode, Node } from './tree.js'
import * as vscode from 'vscode'
import { splitCommandLine } from './command-line.js'
import { environmentOf, itemCommands } from './commands.js'
import { listContainers } from './details.js'

/*
 * The commands of the context menu group `3_inspect`: logs, shells, Compose
 * commands, and details. They run `wt docker <name> -- <arguments>` in
 * terminals, and show what `wt info` prints in an editor.
 */

/** How many lines of each container's log Show Logs shows before it follows them. */
export const logLines = 200

/**
 * The command of Open Shell in a container: bash when the container has it,
 * otherwise sh. It is a fixed script that runs inside the container. Names and
 * other values never become part of it.
 */
export const shellScript = 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'

/** What the inspect commands need from the rest of the extension. */
export interface InspectContext {
  /** Asks for the environment that a command run without a row, such as from the Command Palette, acts on. */
  choose: ChooseEnvironment
  /** What `wt info` reports about an environment, as the store keeps it. */
  info: (repository: Repository, name: string) => Promise<InfoResult>
  terminals: Pick<EnvironmentTerminals, 'run'>
  documents: Pick<InfoDocuments, 'show'>
  /** Writes an error to the output and shows it with its next steps. `title` names what failed. */
  reportError: (title: string, error: Error, context: ErrorContext) => void
}

/** A choice of Show Logs: one service, or all of them. */
interface LogsItem extends vscode.QuickPickItem {
  service?: string
}

/** A choice of Open Shell in Service: a running container. */
interface ShellItem extends vscode.QuickPickItem {
  listed: ListedContainer & { target: ComposeTarget }
}

/** Ends a picker that has nothing to offer, with a message that says why. */
class NothingToPick extends Error {}

/** The arguments that select a container for `docker compose logs` or `exec`: its service, and its number among several. */
function targetArguments(target: ComposeTarget | undefined) {
  if (target === undefined)
    return []
  return target.index === undefined
    ? [target.service]
    : [
        '--index',
        String(target.index),
        target.service,
      ]
}

/**
 * The services whose logs `docker compose logs` can show, in the order of
 * `wt info`, and their containers. It shows the logs of all containers of a
 * service, but none of a one-off container of `docker compose run`.
 */
function logServices(info: EnvironmentInfo) {
  const services = new Map<string, Container[]>()
  for (const container of info.containers) {
    if (container.oneOff !== true) {
      services.set(container.service, [
        ...services.get(container.service) ?? [],
        container,
      ])
    }
  }
  return [...services]
}

function logsItems(info: EnvironmentInfo): LogsItem[] {
  const services = logServices(info)
  if (services.length === 0)
    return []
  return [
    {
      label: 'All services',
      description: services.map(([service]) => service).join(', '),
    },
    ...services.map(([service, containers]) => ({
      label: service,
      description: containers.length === 1
        ? containers[0].status
        : `${containers.length} containers`,
      service,
    })),
  ]
}

/** The running containers that `docker compose exec` can reach, labelled as in the tree. */
function shellItems(info: EnvironmentInfo): ShellItem[] {
  return listContainers(info).flatMap(({ container, label, target }) => target === undefined || container.state !== 'running'
    ? []
    : [
        {
          label,
          description: container.status,
          listed: { container, label, target },
        },
      ])
}

/**
 * Offers the items that `itemsOf` makes of what `wt info` reports. The picker
 * opens right away and shows that it is busy until `wt info` has answered.
 * When there is nothing to pick, it closes and `nothing` says why. An error of
 * `wt info` is reported, and Retry runs `command` again.
 */
async function pick<T extends vscode.QuickPickItem>(
  context: InspectContext,
  node: EnvironmentNode,
  options: { command: string, title: string, placeHolder: string, nothing: string },
  itemsOf: (info: EnvironmentInfo) => T[],
) {
  const items = context.info(node.repository, node.environment.name).then((info) => {
    if (info instanceof Error)
      throw info
    const result = itemsOf(info)
    if (result.length === 0)
      throw new NothingToPick(options.nothing)
    return result
  })
  try {
    return await vscode.window.showQuickPick(items, { title: options.title, placeHolder: options.placeHolder })
  }
  catch (error) {
    if (error instanceof NothingToPick) {
      void vscode.window.showInformationMessage(error.message)
    }
    else {
      context.reportError(options.title, error as Error, {
        node,
        retry: async () => vscode.commands.executeCommand(options.command, node),
      })
    }
    return undefined
  }
}

function showLogs(context: InspectContext, { repository, environment: { name } }: EnvironmentNode, target: ComposeTarget | undefined, label?: string) {
  context.terminals.run({
    repository,
    args: [
      'docker',
      name,
      '--',
      'logs',
      '--follow',
      '--tail',
      String(logLines),
      ...targetArguments(target),
    ],
    name: label === undefined
      ? `Logs: ${name}`
      : `Logs: ${label} (${name})`,
    icon: 'output',
    focus: false,
    shell: false,
  })
}

function openShell(context: InspectContext, { repository, environment: { name } }: EnvironmentNode, target: ComposeTarget, label: string) {
  context.terminals.run({
    repository,
    args: [
      'docker',
      name,
      '--',
      'exec',
      ...targetArguments(target),
      'sh',
      '-c',
      shellScript,
    ],
    name: `Shell: ${label} (${name})`,
    icon: 'terminal',
    focus: true,
    shell: true,
  })
}

async function pickLogs(context: InspectContext, node: EnvironmentNode) {
  const { name } = node.environment
  const choice = await pick(context, node, {
    command: itemCommands.showLogs,
    title: `Show Logs: ${name}`,
    placeHolder: 'Select a service',
    nothing: `${name} has no containers.`,
  }, logsItems)
  if (choice !== undefined) {
    showLogs(context, node, choice.service === undefined
      ? undefined
      : { service: choice.service }, choice.service)
  }
}

async function pickShell(context: InspectContext, node: EnvironmentNode) {
  const { name } = node.environment
  const choice = await pick(context, node, {
    command: itemCommands.openShell,
    title: `Open Shell in Service: ${name}`,
    placeHolder: 'Select a running service',
    nothing: `No service of ${name} is running.`,
  }, shellItems)
  if (choice !== undefined)
    openShell(context, node, choice.listed.target, choice.listed.label)
}

/** The arguments without a leading `docker compose`, which wt adds itself. */
function withoutCompose(args: string[]) {
  if (args[0] === 'docker' && args[1] === 'compose')
    return args.slice(2)
  return args[0] === 'docker-compose'
    ? args.slice(1)
    : args
}

/** The error of a command line that cannot be split, for the validation of the input box. */
function lineError(value: string) {
  const split = splitCommandLine(value)
  return 'error' in split
    ? split.error
    : undefined
}

/** Asks for the arguments of a Compose command and runs it. The box offers the last arguments again. */
function composeRunner(context: InspectContext) {
  let last = ''
  return async ({ repository, environment: { name } }: EnvironmentNode) => {
    const input = await vscode.window.showInputBox({
      title: `Run Compose Command: ${name}`,
      prompt: 'Arguments for docker compose, such as logs -f app. Quote arguments that contain spaces, or put a backslash before a character. Nothing else is interpreted, such as $ or |.',
      placeHolder: 'ps',
      value: last,
      validateInput: lineError,
    })
    if (input === undefined)
      return
    const split = splitCommandLine(input)
    const args = 'args' in split
      ? withoutCompose(split.args)
      : []
    if (args.length === 0)
      return
    last = input
    context.terminals.run({
      repository,
      args: ['docker', name, '--', ...args],
      name: `Compose: ${args.join(' ')} (${name})`,
      icon: 'terminal',
      focus: true,
      shell: false,
    })
  }
}

async function showDetails(context: InspectContext, node: EnvironmentNode) {
  const { repository, environment: { name } } = node
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `wt info ${name}` }, async () => context.documents.show(repository, name))
  }
  catch (error) {
    context.reportError(`Show Details of ${name}`, error as Error, {
      node,
      retry: async () => vscode.commands.executeCommand(itemCommands.showDetails, node),
    })
  }
}

/**
 * Registers the commands that show the logs of an environment or of a
 * service, open a shell in a service, run a Compose command, and show the
 * details of an environment. The commands of an environment ask for the
 * environment when they run from the Command Palette.
 */
export function registerInspectCommands(context: InspectContext): vscode.Disposable[] {
  const forEnvironment = (command: string, run: (node: EnvironmentNode) => Promise<void>) => vscode.commands.registerCommand(command, async (node?: Node) => {
    const target = await environmentOf(node, context.choose, command)
    if (target !== undefined)
      await run(target)
  })
  const forService = (command: string, run: (node: { environment: EnvironmentNode, label: string, target: ComposeTarget }) => void) => vscode.commands.registerCommand(command, (node?: Node) => {
    if (node?.kind === 'service' && node.target !== undefined)
      run({ environment: node.environment, label: node.label, target: node.target })
  })
  return [
    forEnvironment(itemCommands.showLogs, async node => pickLogs(context, node)),
    forService(itemCommands.showServiceLogs, ({ environment, label, target }) => showLogs(context, environment, target, label)),
    forEnvironment(itemCommands.openShell, async node => pickShell(context, node)),
    forService(itemCommands.openServiceShell, ({ environment, label, target }) => openShell(context, environment, target, label)),
    forEnvironment(itemCommands.runComposeCommand, composeRunner(context)),
    forEnvironment(itemCommands.showDetails, async node => showDetails(context, node)),
  ]
}
