import type { Container, Environment, EnvironmentInfo } from './cli.js'
import type { Icon } from './environments.js'
import type { Repository } from './repositories.js'
import type { EnvironmentStore, RepositoryState } from './store.js'
import * as vscode from 'vscode'
import { itemCommands } from './commands.js'
import { containerLabels, firstLine, messageTooltip, presentContainer, urlTooltip, volumeTooltip } from './details.js'
import { contains, environmentTooltip, presentEnvironment, showsDetails } from './environments.js'
import { renderTooltip } from './markdown.js'

export interface RepositoryNode { kind: 'repository', state: RepositoryState }
export interface EnvironmentNode { kind: 'environment', repository: Repository, environment: Environment }
/** Why `wt ls` failed for a repository, or `wt info` for an environment. */
export interface ErrorNode { kind: 'error', id: string, title: string, error: Error }
/** Why the last create or reset of an environment failed. */
export interface FailureNode { kind: 'failure', id: string, message: string }
/** A container of an environment. */
export interface ServiceNode { kind: 'service', id: string, environment: EnvironmentNode, container: Container, label: string }
export interface UrlNode { kind: 'url', id: string, service: ServiceNode, url: string }
/** The volumes of an environment, as pairs of the name in the Compose file and the Docker volume. */
export interface VolumesNode { kind: 'volumes', id: string, volumes: Array<[name: string, volume: string]> }
export interface VolumeNode { kind: 'volume', id: string, name: string, volume: string }

export type Node
  = | RepositoryNode
    | EnvironmentNode
    | ErrorNode
    | FailureNode
    | ServiceNode
    | UrlNode
    | VolumesNode
    | VolumeNode

/** The ID of an environment row. Names never contain `:`, so the IDs of the rows below it stay unique. */
function environmentId({ repository, environment }: EnvironmentNode) {
  return `${repository.commonDir}::${environment.name}`
}

function themeIcon({ id, color }: Icon) {
  return new vscode.ThemeIcon(id, color === undefined
    ? undefined
    : new vscode.ThemeColor(color))
}

const errorIcon: Icon = { id: 'error', color: 'list.errorForeground' }

function repositoryItem(repository: Repository) {
  const item = new vscode.TreeItem(repository.name, vscode.TreeItemCollapsibleState.Expanded)
  item.id = repository.commonDir
  item.iconPath = new vscode.ThemeIcon('repo')
  item.tooltip = repository.folders.join('\n')
  item.contextValue = 'repository'
  return item
}

/** A row with the first line of a message and the whole message in its tooltip. */
function messageItem(id: string, title: string, message: string, contextValue: string) {
  const item = new vscode.TreeItem(firstLine(message), vscode.TreeItemCollapsibleState.None)
  item.id = id
  item.iconPath = themeIcon(errorIcon)
  item.tooltip = renderTooltip(messageTooltip(title, message))
  item.contextValue = contextValue
  return item
}

/** A service row. One with URLs starts expanded, so they can be clicked right away. */
function serviceItem({ id, container, label }: ServiceNode) {
  const presentation = presentContainer(container, label)
  const item = new vscode.TreeItem(presentation.label, container.urls.length > 0
    ? vscode.TreeItemCollapsibleState.Expanded
    : vscode.TreeItemCollapsibleState.None)
  item.id = id
  item.description = presentation.description
  item.accessibilityInformation = { label: presentation.accessibilityLabel }
  item.iconPath = themeIcon(presentation.icon)
  item.contextValue = presentation.contextValue
  item.tooltip = renderTooltip(presentation.tooltip)
  return item
}

/** A URL row. Clicking it opens the URL. */
function urlItem(node: UrlNode) {
  const item = new vscode.TreeItem(node.url, vscode.TreeItemCollapsibleState.None)
  item.id = node.id
  item.iconPath = new vscode.ThemeIcon('globe')
  item.contextValue = 'url'
  item.tooltip = renderTooltip(urlTooltip(node.service.container.service, node.url))
  item.command = {
    command: itemCommands.openInBrowser,
    title: 'Open in Browser',
    arguments: [node],
  }
  return item
}

/** The row that holds the volumes. Its description counts them. */
function volumesItem({ id, volumes }: VolumesNode) {
  const item = new vscode.TreeItem('Volumes', vscode.TreeItemCollapsibleState.Collapsed)
  item.id = id
  item.description = String(volumes.length)
  item.iconPath = new vscode.ThemeIcon('database')
  item.contextValue = 'volumes'
  return item
}

/** A volume row: the name in the Compose file, and the Docker volume of this environment. */
function volumeItem({ id, name, volume }: VolumeNode) {
  const item = new vscode.TreeItem(name, vscode.TreeItemCollapsibleState.None)
  item.id = id
  item.description = volume
  item.iconPath = new vscode.ThemeIcon('database')
  item.contextValue = 'volume'
  item.tooltip = renderTooltip(volumeTooltip(name, volume))
  return item
}

/** The rows below an environment: why its setup failed, its services, and its volumes. */
function detailNodes(environment: EnvironmentNode, info: EnvironmentInfo): Node[] {
  const id = environmentId(environment)
  const labels = containerLabels(info.containers, info.projectName)
  const volumes = Object.entries(info.volumes)
  const nodes: Node[] = info.containers.map((container, index) => ({
    kind: 'service',
    id: `${id}::service::${container.name}`,
    environment,
    container,
    label: labels[index],
  }))
  if (info.error !== null)
    nodes.unshift({ kind: 'failure', id: `${id}::failure`, message: info.error })
  if (volumes.length > 0)
    nodes.push({ kind: 'volumes', id: `${id}::volumes`, volumes })
  return nodes
}

/**
 * The environments of the workspace's repositories, grouped by repository when
 * there are several. Below each environment are its services with their URLs,
 * and its volumes. They come from `wt info`, which runs when the environment
 * is expanded or hovered, and the store keeps its result until the next
 * refresh.
 */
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

  async getChildren(node?: Node): Promise<Node[]> {
    if (node === undefined) {
      const states = this.store.list()
      return states.length === 1
        ? this.childrenOf(states[0])
        : states.map(state => ({ kind: 'repository', state }))
    }
    switch (node.kind) {
      case 'repository':
        return this.childrenOf(node.state)
      case 'environment':
        return this.environmentChildren(node)
      case 'service':
        return node.container.urls.map((url, index) => ({
          kind: 'url',
          id: `${node.id}::url::${index}`,
          service: node,
          url,
        }))
      case 'volumes':
        return node.volumes.map(([name, volume]) => ({
          kind: 'volume',
          id: `${node.id}::${name}`,
          name,
          volume,
        }))
      case 'error':
      case 'failure':
      case 'url':
      case 'volume':
        return []
    }
  }

  getTreeItem(node: Node): vscode.TreeItem {
    switch (node.kind) {
      case 'repository':
        return repositoryItem(node.state.repository)
      case 'environment':
        return this.environmentItem(node)
      case 'error':
        return messageItem(node.id, node.title, node.error.message, 'error')
      case 'failure':
        return messageItem(node.id, 'Setup failed', node.message, 'failure')
      case 'service':
        return serviceItem(node)
      case 'url':
        return urlItem(node)
      case 'volumes':
        return volumesItem(node)
      case 'volume':
        return volumeItem(node)
    }
  }

  /**
   * Builds the tooltip of an environment when it is hovered. It shows the
   * services and volumes, so it waits for `wt info`, which runs only now or
   * when the environment is expanded.
   */
  async resolveTreeItem(item: vscode.TreeItem, node: Node): Promise<vscode.TreeItem> {
    if (node.kind === 'environment') {
      const info = showsDetails(node.environment)
        ? await this.store.info(node.repository, node.environment.name)
        : undefined
      item.tooltip = renderTooltip(environmentTooltip(node.environment, info))
    }
    return item
  }

  dispose() {
    this.subscription.dispose()
    this.changed.dispose()
  }

  private childrenOf({ repository, environments = [], error }: RepositoryState): Node[] {
    if (error !== undefined) {
      return [
        {
          kind: 'error',
          id: `${repository.commonDir}::error`,
          title: 'wt ls failed',
          error,
        },
      ]
    }
    return environments.map(environment => ({ kind: 'environment', repository, environment }))
  }

  /** An environment that is being set up has nothing below it. */
  private async environmentChildren(node: EnvironmentNode): Promise<Node[]> {
    if (!showsDetails(node.environment))
      return []
    const info = await this.store.info(node.repository, node.environment.name)
    return info instanceof Error
      ? [
          {
            kind: 'error',
            id: `${environmentId(node)}::error`,
            title: 'wt info failed',
            error: info,
          },
        ]
      : detailNodes(node, info)
  }

  /**
   * The environment this window has open starts expanded, and one that is
   * being set up cannot be expanded. Its tooltip comes from `resolveTreeItem`.
   */
  private environmentItem(node: EnvironmentNode) {
    const { path } = node.environment
    const current = path !== null && this.folders().some(folder => contains(path, folder))
    const presentation = presentEnvironment(node.environment, current)
    const collapsibleState = !showsDetails(node.environment)
      ? vscode.TreeItemCollapsibleState.None
      : current
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed
    const item = new vscode.TreeItem(presentation.label, collapsibleState)
    item.id = environmentId(node)
    item.description = presentation.description
    item.accessibilityInformation = { label: presentation.accessibilityLabel }
    item.iconPath = themeIcon(presentation.icon)
    item.contextValue = presentation.contextValue
    return item
  }
}
