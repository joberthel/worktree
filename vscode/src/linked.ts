import type { Environment } from './cli.js'
import type { Repository } from './repositories.js'
import type { EnvironmentStore, RepositoryState } from './store.js'
import type { Tooltip, TooltipLine } from './tooltip.js'
import type { EnvironmentNode, LinkNode } from './tree.js'
import { existsSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import * as vscode from 'vscode'
import { internalCommands } from './commands.js'
import { renderTooltip } from './markdown.js'
import { repositoryName } from './repositories.js'
import { field } from './tooltip.js'

/*
 * Linked worktrees. A worktree of a nested repository, such as a Shopware
 * plugin, runs inside an environment of its host repository, and `wt ls`
 * links both sides: the host environment names the nested worktree in
 * `nested`, and the nested worktree names its host environment in `host`.
 * The view describes each side with the other repository, and the first row
 * below each one leads to the other. wt removes and resets both from the
 * nested repository.
 */

/** The other worktree of a linked pair, as one side sees it. */
export interface Link {
  /** `hosts` on the host environment, `hostedBy` on the worktree of the nested repository. */
  role: 'hosts' | 'hostedBy'
  /** The other worktree's name in its repository. */
  name: string
  /** The other worktree, or null when the host environment is missing. */
  path: string | null
  /** The other repository's shared Git directory, with symbolic links resolved. */
  gitCommonDir: string
  /** A checkout of the other repository, where wt runs for the other worktree. */
  checkout: string
}

/** The label of the button that opens the other worktree when the view does not show it. */
export const openLinkedTitle = 'Open in New Window'

/** The other worktree of an environment, or undefined when it has none. */
export function linkOf({ host, nested }: Environment): Link | undefined {
  if (nested != null) {
    return {
      role: 'hosts',
      name: nested.name,
      path: nested.path,
      gitCommonDir: nested.gitCommonDir,
      checkout: nested.repository,
    }
  }
  return host == null
    ? undefined
    : {
        role: 'hostedBy',
        name: host.name,
        path: host.path,
        gitCommonDir: host.gitCommonDir,
        checkout: host.repository,
      }
}

/** What the view knows about the other repository, when the workspace has it. */
function linkedState(states: readonly RepositoryState[], { gitCommonDir }: Link) {
  return states.find(({ repository }) => repository.realCommonDir === gitCommonDir)
}

/** The name of the other repository, as the view names it, also when the workspace does not have it. */
export function linkedRepositoryName(states: readonly RepositoryState[], link: Link) {
  return linkedState(states, link)?.repository.name ?? repositoryName(link.gitCommonDir, link.checkout)
}

/** The row of the other worktree, when the view lists it. */
export function linkedNode(states: readonly RepositoryState[], link: Link): EnvironmentNode | undefined {
  const state = linkedState(states, link)
  const environment = state?.environments?.find(({ name }) => name === link.name)
  return state === undefined || environment === undefined
    ? undefined
    : { kind: 'environment', repository: state.repository, environment }
}

/** The row of the worktree that is linked to an environment of a repository, when the view lists both. */
export function counterpart(states: readonly RepositoryState[], repository: Repository, name: string): EnvironmentNode | undefined {
  const environment = states
    .find(state => state.repository.commonDir === repository.commonDir)
    ?.environments
    ?.find(candidate => candidate.name === name)
  const link = environment === undefined
    ? undefined
    : linkOf(environment)
  return link === undefined
    ? undefined
    : linkedNode(states, link)
}

/** What the description of a linked row says: "hosts <repository>" or "in <repository>". */
export function linkDescription(states: readonly RepositoryState[], link: Link) {
  const name = linkedRepositoryName(states, link)
  return link.role === 'hosts'
    ? `hosts ${name}`
    : `in ${name}`
}

/** What the row that leads to the other worktree means, such as "Hosts the demo worktree feature/x". */
export function linkSentence(states: readonly RepositoryState[], link: Link) {
  const what = `the ${linkedRepositoryName(states, link)} worktree ${link.name}`
  return link.role === 'hosts'
    ? `Hosts ${what}`
    : `Hosted by ${what}`
}

/**
 * The lines of a hover about the other worktree: its name, which is a link
 * that shows it in the view, with a copy button and its repository, and its
 * path with a link and a copy button.
 */
export function linkLines(states: readonly RepositoryState[], link: Link): TooltipLine[] {
  const lines: TooltipLine[] = [
    {
      label: link.role === 'hosts'
        ? 'Hosts'
        : 'Hosted by',
      values: [
        {
          text: link.name,
          command: {
            id: internalCommands.showLinked,
            args: [link],
          },
          copy: { name: 'Linked worktree name' },
        },
        {
          text: linkedRepositoryName(states, link),
        },
      ],
    },
  ]
  if (link.path !== null)
    lines.push(field('Linked path', link.path, { opens: 'folder', copy: true }))
  return lines
}

/** The hover of the row that leads to the other worktree. */
export function linkTooltip(states: readonly RepositoryState[], link: Link): Tooltip {
  return {
    title: linkSentence(states, link),
    sections: [
      linkLines(states, link),
    ],
  }
}

/**
 * The row that leads to the other worktree of a linked pair: the blue link
 * icon and the name of the other repository, as the view names it. Clicking
 * it shows the other worktree in the view.
 */
export function linkItem(states: readonly RepositoryState[], { id, link }: LinkNode) {
  const item = new vscode.TreeItem(linkedRepositoryName(states, link), vscode.TreeItemCollapsibleState.None)
  item.id = id
  item.accessibilityInformation = {
    label: linkSentence(states, link),
  }
  item.iconPath = new vscode.ThemeIcon('link', new vscode.ThemeColor('charts.blue'))
  item.contextValue = 'link'
  item.tooltip = renderTooltip(linkTooltip(states, link))
  item.command = {
    command: internalCommands.showLinked,
    title: 'Show in Worktrees View',
    arguments: [link],
  }
  return item
}

/**
 * The checkout of the other repository where wt runs for the other worktree:
 * the one that `wt create` ran in, or when that is gone, the main checkout of
 * the repository. Undefined when neither exists.
 */
export function linkedCheckout({ checkout, gitCommonDir }: Link) {
  if (existsSync(checkout))
    return checkout
  const main = dirname(gitCommonDir)
  return basename(gitCommonDir) === '.git' && existsSync(main)
    ? main
    : undefined
}

/** What showing the other worktree needs from the rest of the extension. */
export interface LinkedContext {
  store: Pick<EnvironmentStore, 'list'>
  /** Shows an environment in the Worktrees view: selects it, expands its repository, and scrolls to it. */
  reveal: (node: EnvironmentNode) => Thenable<void>
}

/**
 * Shows the other worktree in the view. When the view does not list it,
 * because the workspace does not have its repository or `wt ls` does not
 * list it, it says so and offers to open the worktree in a new window when
 * its folder exists.
 */
async function showLinked({ store, reveal }: LinkedContext, link: Link) {
  const states = store.list()
  const node = linkedNode(states, link)
  if (node !== undefined) {
    await reveal(node)
    return
  }
  const repository = linkedRepositoryName(states, link)
  const message = linkedState(states, link) === undefined
    ? `${repository} is not open in this window, so the Worktrees view does not show ${link.name}.`
    : `The Worktrees view does not list ${link.name} of ${repository}.`
  const { path } = link
  if (path === null || !existsSync(path)) {
    void vscode.window.showInformationMessage(message)
    return
  }
  if (await vscode.window.showInformationMessage(message, openLinkedTitle) === openLinkedTitle)
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(path), { forceNewWindow: true })
}

/** Registers the command of the link rows and the links in the hovers, which takes the link. */
export function registerLinkedCommands(context: LinkedContext): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand(internalCommands.showLinked, async (link: Link) => showLinked(context, link)),
  ]
}

/** The row that leads to the other worktree of a linked pair below the environment with the row ID `id`, or none. */
export function linkNodes(node: EnvironmentNode, id: string): LinkNode[] {
  const link = linkOf(node.environment)
  return link === undefined
    ? []
    : [
        {
          kind: 'link',
          id: `${id}::link`,
          environment: node,
          link,
        },
      ]
}
