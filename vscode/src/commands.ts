import type { OperationRequest } from './operations.js'
import type { EnvironmentNode, Node } from './tree.js'
import * as vscode from 'vscode'
import { lifecycleWords, mainRequest } from './main-checkout.js'
import { copyToClipboard } from './markdown.js'

/** How long the status bar confirms a copy. */
export const copiedMessageTimeout = 3000

/**
 * Commands of the items in the Worktrees view. VS Code passes them the item's
 * node. The commands of an environment ask for the environment when they run
 * without a node, from the Command Palette. Some of them act on the row of
 * the main checkout too: the lifecycle commands, and those that open its
 * folder.
 */
export const itemCommands = {
  /** The globe of a service row: opens its first URL. On an environment, opens its URL. */
  openUrl: 'wt.openUrl',
  /** Opens a URL row. Clicking the row runs it too. */
  openInBrowser: 'wt.openInBrowser',
  copyUrl: 'wt.copyUrl',
  copyVolumeName: 'wt.copyVolumeName',
  start: 'wt.start',
  stop: 'wt.stop',
  restart: 'wt.restart',
  openInNewWindow: 'wt.openInNewWindow',
  openInCurrentWindow: 'wt.openInCurrentWindow',
  /** The inline action and the Command Palette entry that open a terminal in the worktree. */
  openTerminal: 'wt.openTerminal',
  /** The same as `openTerminal`, with the title of the context menu. */
  openInIntegratedTerminal: 'wt.openInIntegratedTerminal',
  /** Reveals the worktree in the file manager, with the title of macOS. */
  revealInFinder: 'wt.revealInFinder',
  /** The same, with the title of Windows. */
  revealInFileExplorer: 'wt.revealInFileExplorer',
  /** The same, with the title of Linux. */
  openContainingFolder: 'wt.openContainingFolder',
  copyPath: 'wt.copyPath',
  /** Shows an environment in the Worktrees view. */
  reveal: 'wt.reveal',
  /** Asks for a service of an environment and follows its logs, or those of all services, in a terminal. */
  showLogs: 'wt.showLogs',
  /** Follows the logs of the container of a service row in a terminal. */
  showServiceLogs: 'wt.showServiceLogs',
  /** Asks for a running service of an environment and opens a shell in it in a terminal. */
  openShell: 'wt.openShell',
  /** Opens a shell in the container of a service row in a terminal. */
  openServiceShell: 'wt.openServiceShell',
  /** Asks for the arguments of a Docker Compose command and runs it for an environment in a terminal. */
  runComposeCommand: 'wt.runComposeCommand',
  /** Shows what `wt info` prints about an environment in a read-only editor. */
  showDetails: 'wt.showDetails',
  /** Asks with the plan of `wt reset --dry-run`, then resets an environment. The "Retry with wt reset" row runs it too. */
  reset: 'wt.reset',
  /** Asks with the plan of `wt rm --dry-run`, then removes an environment. */
  remove: 'wt.remove',
  /** Asks with the plan of `wt unlock --dry-run`, then removes the lock of an environment, or else the repository lock. */
  unlock: 'wt.unlock',
  /** Asks for the name and start point of a new environment and creates it with `wt create`. On a repository row, it creates it there. */
  createEnvironment: 'wt.createEnvironment',
} as const

/** Commands that only the buttons of the extension run, so package.json does not declare them. */
export const internalCommands = {
  /** Runs `docker compose up -d` in a terminal at the top level of the checkout of a folder. It takes the repository and the folder. */
  startSourceProject: 'wt.startSourceProject',
  /** Shows an environment in the Worktrees view. It takes the shared Git directory of the repository and the name, so a link in a notification can run it. */
  showEnvironment: 'wt.showEnvironment',
  /** Shows the other worktree of a linked pair in the Worktrees view. It takes the link, so a link in a hover can run it. */
  showLinked: 'wt.showLinked',
} as const

/** What the commands of an environment need from the rest of the extension. */
export interface CommandContext {
  /** Runs the operations of wt, such as `wt stop`. */
  operations: { run: (request: OperationRequest) => Promise<unknown> }
  /** Asks for the environment that a command run without a row, such as from the Command Palette, acts on. */
  choose: ChooseEnvironment
  /** Shows an environment in the Worktrees view. */
  reveal: (node: EnvironmentNode) => Thenable<void>
}

/** The lifecycle commands and their actions. `lifecycleWords` has the words that the progress and the row use for them. */
const lifecycle = [
  { command: itemCommands.start, action: 'start' },
  { command: itemCommands.stop, action: 'stop' },
  { command: itemCommands.restart, action: 'restart' },
] as const

/** The URL of a URL row, the first URL of a service row, or the URL of an environment. */
export function urlOf(node: Node | undefined): string | undefined {
  if (node?.kind === 'url')
    return node.url
  if (node?.kind === 'service')
    return node.container.urls.at(0)
  return node?.kind === 'environment'
    ? node.environment.url ?? undefined
    : undefined
}

/** Asks for the environment that a command acts on, or resolves with undefined when the user closed the picker. */
export type ChooseEnvironment = (command: string) => Promise<EnvironmentNode | undefined>

/** The environment of a row, or for a command run without a row, the one the user picks. */
export async function environmentOf(node: Node | undefined, choose: ChooseEnvironment, command: string) {
  if (node === undefined)
    return choose(command)
  return node.kind === 'environment'
    ? node
    : undefined
}

/**
 * Copies a value, such as a path from a tooltip, and confirms it in the status
 * bar by its name, such as "Copied Path". The value itself can be long, such as
 * the output of a failed command.
 */
async function copy(value: string | undefined, name: string) {
  if (value === undefined)
    return
  await vscode.env.clipboard.writeText(value)
  vscode.window.setStatusBarMessage(`Copied ${name}`, copiedMessageTimeout)
}

/** Opens a web URL in the browser. URLs come from container labels, so other schemes are not opened. */
async function openInBrowser(url: string | undefined) {
  if (url === undefined)
    return
  const uri = vscode.Uri.parse(url)
  const scheme = uri.scheme.toLowerCase()
  if (scheme === 'http' || scheme === 'https')
    await vscode.env.openExternal(uri)
}

/** Opens a worktree in a new window, or in this one. */
async function openFolder(path: string | undefined, newWindow: boolean) {
  if (path === undefined)
    return
  await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(path), newWindow
    ? { forceNewWindow: true }
    : { forceReuseWindow: true })
}

/** Opens an integrated terminal in a worktree. */
function openTerminal(path: string | undefined) {
  if (path === undefined)
    return
  vscode.window.createTerminal({ cwd: path }).show()
}

/** Reveals a worktree in the file manager of the operating system. */
async function revealInOS(path: string | undefined) {
  if (path === undefined)
    return
  await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path))
}

/** Registers the copy button of the tooltips and the commands of the items. */
export function registerCommands(context: CommandContext): vscode.Disposable[] {
  const register = (command: string, run: (node?: Node) => unknown) => vscode.commands.registerCommand(command, run)
  const pathOf = async (command: string, node?: Node) => node?.kind === 'main'
    ? node.main.path
    : (await environmentOf(node, context.choose, command))?.environment.path ?? undefined
  return [
    vscode.commands.registerCommand(copyToClipboard, async (value?: string, name?: string) => copy(value, name ?? 'value')),
    register(itemCommands.openUrl, async node => openInBrowser(urlOf(node ?? await context.choose(itemCommands.openUrl)))),
    register(itemCommands.openInBrowser, async node => openInBrowser(urlOf(node))),
    register(itemCommands.copyUrl, async node => copy(urlOf(node), 'URL')),
    register(itemCommands.copyVolumeName, async node => copy(node?.kind === 'volume'
      ? node.volume
      : undefined, 'Docker volume')),
    ...lifecycle.map(({ command, action }) => register(command, async (node) => {
      const { title, activity } = lifecycleWords[action]
      if (node?.kind === 'main') {
        const request = mainRequest(node, action)
        if (request !== undefined)
          await context.operations.run(request)
        return
      }
      const target = await environmentOf(node, context.choose, command)
      if (target === undefined)
        return
      const { name } = target.environment
      await context.operations.run({
        repository: target.repository,
        name,
        args: [action, name],
        title: `${title} ${name}`,
        activity,
        node: target,
        retry: async () => vscode.commands.executeCommand(command, target),
      })
    })),
    register(itemCommands.openInNewWindow, async node => openFolder(await pathOf(itemCommands.openInNewWindow, node), true)),
    register(itemCommands.openInCurrentWindow, async node => openFolder(await pathOf(itemCommands.openInCurrentWindow, node), false)),
    register(itemCommands.openTerminal, async node => openTerminal(await pathOf(itemCommands.openTerminal, node))),
    register(itemCommands.openInIntegratedTerminal, async node => openTerminal(await pathOf(itemCommands.openInIntegratedTerminal, node))),
    register(itemCommands.revealInFinder, async node => revealInOS(await pathOf(itemCommands.revealInFinder, node))),
    register(itemCommands.revealInFileExplorer, async node => revealInOS(await pathOf(itemCommands.revealInFileExplorer, node))),
    register(itemCommands.openContainingFolder, async node => revealInOS(await pathOf(itemCommands.openContainingFolder, node))),
    register(itemCommands.copyPath, async node => copy(await pathOf(itemCommands.copyPath, node), 'Path')),
    register(itemCommands.reveal, async (node) => {
      const target = await environmentOf(node, context.choose, itemCommands.reveal)
      if (target !== undefined)
        await context.reveal(target)
    }),
  ]
}
