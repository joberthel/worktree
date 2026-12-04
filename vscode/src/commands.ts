import type { Node } from './tree.js'
import * as vscode from 'vscode'
import { copyToClipboard } from './markdown.js'

/** How long the status bar confirms a copy. */
export const copiedMessageTimeout = 3000

/** Commands of the items in the Worktrees view. VS Code passes them the item's node. */
export const itemCommands = {
  /** The globe of a service row: opens its first URL. */
  openUrl: 'wt.openUrl',
  /** Opens a URL row. Clicking the row runs it too. */
  openInBrowser: 'wt.openInBrowser',
  copyUrl: 'wt.copyUrl',
  copyVolumeName: 'wt.copyVolumeName',
} as const

/** The URL of a URL row, or the first URL of a service row. */
export function urlOf(node: Node | undefined): string | undefined {
  if (node?.kind === 'url')
    return node.url
  return node?.kind === 'service'
    ? node.container.urls.at(0)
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

/** Registers the copy button of the tooltips and the commands of the items. */
export function registerCommands(): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand(copyToClipboard, async (value?: string, name?: string) => copy(value, name ?? 'value')),
    vscode.commands.registerCommand(itemCommands.openUrl, async (node?: Node) => openInBrowser(urlOf(node))),
    vscode.commands.registerCommand(itemCommands.openInBrowser, async (node?: Node) => openInBrowser(urlOf(node))),
    vscode.commands.registerCommand(itemCommands.copyUrl, async (node?: Node) => copy(urlOf(node), 'URL')),
    vscode.commands.registerCommand(itemCommands.copyVolumeName, async (node?: Node) => copy(node?.kind === 'volume'
      ? node.volume
      : undefined, 'Docker volume')),
  ]
}
