import type { Environment } from './cli.js'
import type { EnvironmentPresentation } from './environments.js'
import type { Repository } from './repositories.js'
import type { EnvironmentStore, RepositoryState } from './store.js'
import * as vscode from 'vscode'
import { contains, presentEnvironment } from './environments.js'

export type Node
  = | { kind: 'repository', state: RepositoryState }
    | { kind: 'environment', repository: Repository, environment: Environment }
    | { kind: 'error', repository: Repository, error: Error }

/** The command a folder link in the tooltip runs. */
const revealFolder = 'revealFileInOS'

/** The command a copy button in the tooltip runs, with the value to copy. */
export const copyToClipboard = 'wt.copyToClipboard'

/** A Markdown link target. Parentheses are escaped because a closing one would end the target. */
function escapeTarget(target: string) {
  return target.replaceAll('(', '%28').replaceAll(')', '%29')
}

function commandTarget(command: string, args: unknown[]) {
  return escapeTarget(`command:${command}?${encodeURIComponent(JSON.stringify(args))}`)
}

function linkTarget(opens: 'url' | 'folder', value: string) {
  return opens === 'url'
    ? escapeTarget(value)
    : commandTarget(revealFolder, [
        vscode.Uri.file(value),
      ])
}

/**
 * The path and the URL are links, and values that are worth pasting have a
 * copy button. Besides being useful, links keep the hover open when the mouse
 * moves onto it: VS Code closes a hover without a link as soon as the mouse
 * leaves the tree item.
 */
function tooltip({ title, fields }: EnvironmentPresentation['tooltip']) {
  const markdown = new vscode.MarkdownString()
  markdown.supportThemeIcons = true
  markdown.isTrusted = {
    enabledCommands: [revealFolder, copyToClipboard],
  }
  markdown.appendMarkdown('**').appendText(title).appendMarkdown('**\n\n')
  for (const { label, value, opens, copy } of fields) {
    markdown.appendText(`${label}: `)
    if (opens === undefined)
      markdown.appendText(value)
    else
      markdown.appendMarkdown('[').appendText(value).appendMarkdown(`](${linkTarget(opens, value)})`)
    if (copy === true)
      markdown.appendMarkdown(` [$(copy)](${commandTarget(copyToClipboard, [value])} "Copy ${label}")`)
    markdown.appendMarkdown('  \n')
  }
  return markdown
}

function repositoryItem(repository: Repository) {
  const item = new vscode.TreeItem(repository.name, vscode.TreeItemCollapsibleState.Expanded)
  item.id = repository.commonDir
  item.iconPath = new vscode.ThemeIcon('repo')
  item.tooltip = repository.folders.join('\n')
  item.contextValue = 'repository'
  return item
}

function errorItem(repository: Repository, error: Error) {
  const item = new vscode.TreeItem(error.message, vscode.TreeItemCollapsibleState.None)
  item.id = `${repository.commonDir}::error`
  item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('list.errorForeground'))
  item.tooltip = error.message
  item.contextValue = 'error'
  return item
}

/** The environments of the workspace's repositories, grouped by repository when there are several. */
export class EnvironmentTree implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<undefined>()
  private readonly subscription: { dispose: () => void }
  readonly onDidChangeTreeData = this.changed.event

  constructor(
    private readonly store: EnvironmentStore,
    /** Paths of the workspace folders, to recognize the environment this window has open. */
    private readonly folders: () => readonly string[],
  ) {
    this.subscription = store.onDidChange(() => this.changed.fire(undefined))
  }

  getChildren(node?: Node): Node[] {
    if (node === undefined) {
      const states = this.store.list()
      return states.length === 1
        ? this.childrenOf(states[0])
        : states.map(state => ({ kind: 'repository', state }))
    }
    return node.kind === 'repository'
      ? this.childrenOf(node.state)
      : []
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'repository')
      return repositoryItem(node.state.repository)
    if (node.kind === 'error')
      return errorItem(node.repository, node.error)
    return this.environmentItem(node.repository, node.environment)
  }

  dispose() {
    this.subscription.dispose()
    this.changed.dispose()
  }

  private childrenOf({ repository, environments = [], error }: RepositoryState): Node[] {
    if (error !== undefined) {
      return [
        { kind: 'error', repository, error },
      ]
    }
    return environments.map(environment => ({ kind: 'environment', repository, environment }))
  }

  private environmentItem(repository: Repository, environment: Environment) {
    const { path } = environment
    const current = path !== null && this.folders().some(folder => contains(path, folder))
    const presentation = presentEnvironment(environment, current)
    const { id, color } = presentation.icon
    const item = new vscode.TreeItem(presentation.label, vscode.TreeItemCollapsibleState.None)
    item.id = `${repository.commonDir}::${environment.name}`
    item.description = presentation.description
    item.accessibilityInformation = { label: presentation.accessibilityLabel }
    item.iconPath = new vscode.ThemeIcon(id, color === undefined
      ? undefined
      : new vscode.ThemeColor(color))
    item.contextValue = presentation.contextValue
    item.tooltip = tooltip(presentation.tooltip)
    return item
  }
}
