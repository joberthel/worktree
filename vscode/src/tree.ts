import type { EnvironmentState, EnvironmentStateKind } from '../../src/environment-state.js'
import type { Container, Environment, EnvironmentInfo } from './cli.js'
import type { ComposeTarget } from './details.js'
import type { EnvironmentPresentation, Icon } from './environments.js'
import type { Operations } from './operations.js'
import type { Repository } from './repositories.js'
import type { EnvironmentStore, RepositoryState } from './store.js'
import * as vscode from 'vscode'
import { itemCommands } from './commands.js'
import { firstLine, listContainers, messageTooltip, presentContainer, urlTooltip, volumeTooltip } from './details.js'
import { contains, environmentTooltip, presentEnvironment, shownState, showsDetails } from './environments.js'
import { renderTooltip } from './markdown.js'

export interface RepositoryNode { kind: 'repository', state: RepositoryState }
export interface EnvironmentNode { kind: 'environment', repository: Repository, environment: Environment }
/** Why `wt ls` failed for a repository, or `wt info` for an environment. */
export interface ErrorNode { kind: 'error', id: string, title: string, error: Error }
/** Why the last create or reset of an environment failed. */
export interface FailureNode { kind: 'failure', id: string, message: string }
/** The row below the failure of an environment that resets it. */
export interface RetryNode { kind: 'retry', id: string, environment: EnvironmentNode }
/**
 * A container of an environment. `target` is where `docker compose logs` and
 * `exec` find it, and undefined for a one-off container of `docker compose run`.
 */
export interface ServiceNode { kind: 'service', id: string, environment: EnvironmentNode, container: Container, label: string, target: ComposeTarget | undefined }
export interface UrlNode { kind: 'url', id: string, service: ServiceNode, url: string }
/** The volumes of an environment, as pairs of the name in the Compose file and the Docker volume. */
export interface VolumesNode { kind: 'volumes', id: string, volumes: Array<[name: string, volume: string]> }
export interface VolumeNode { kind: 'volume', id: string, name: string, volume: string }

export type Node
  = | RepositoryNode
    | EnvironmentNode
    | ErrorNode
    | FailureNode
    | RetryNode
    | ServiceNode
    | UrlNode
    | VolumesNode
    | VolumeNode

/** Which environments the view shows, such as only the running ones. */
export interface EnvironmentFilter {
  /** Whether the view shows an environment in this state. */
  matches: (kind: EnvironmentStateKind) => boolean
  /** Whether the filter hides any state. */
  readonly active: boolean
  readonly onDidChange: vscode.Event<unknown>
}

/** How an environment looks, for the pickers that list it. */
export interface EnvironmentDescription {
  node: EnvironmentNode
  presentation: EnvironmentPresentation
  /** The state it is shown in, which is busy while this window runs an operation on it. */
  state: EnvironmentState
  /** Whether this window has it open. */
  current: boolean
}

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

/** The "Retry with wt reset" row. Clicking it resets the environment, after the confirmation. */
function retryItem({ id, environment }: RetryNode) {
  const item = new vscode.TreeItem('Retry with wt reset', vscode.TreeItemCollapsibleState.None)
  item.id = id
  item.iconPath = new vscode.ThemeIcon('history')
  item.contextValue = 'retry'
  item.command = {
    command: itemCommands.reset,
    title: 'Reset',
    arguments: [environment],
  }
  return item
}

/** A service row. One with URLs starts collapsed, so that expanding an environment shows only its services. */
function serviceItem({ id, container, label, target }: ServiceNode) {
  const presentation = presentContainer(container, label, target === undefined)
  const item = new vscode.TreeItem(presentation.label, container.urls.length > 0
    ? vscode.TreeItemCollapsibleState.Collapsed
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

/** The rows below an environment: why its setup failed and the row that retries it, its services, and its volumes. */
function detailNodes(environment: EnvironmentNode, info: EnvironmentInfo): Node[] {
  const id = environmentId(environment)
  const volumes = Object.entries(info.volumes)
  const nodes: Node[] = listContainers(info).map(({ container, label, target }) => ({
    kind: 'service',
    id: `${id}::service::${container.name}`,
    environment,
    container,
    label,
    target,
  }))
  if (info.error !== null) {
    nodes.unshift(
      { kind: 'failure', id: `${id}::failure`, message: info.error },
      { kind: 'retry', id: `${id}::retry`, environment },
    )
  }
  if (volumes.length > 0)
    nodes.push({ kind: 'volumes', id: `${id}::volumes`, volumes })
  return nodes
}

/**
 * The environments of the workspace's repositories, grouped by repository when
 * there are several. Below each environment are its services with their URLs,
 * and its volumes. They come from `wt info`, which runs for each shown
 * environment, one after the other, once the view lists them, so that its
 * tooltip is ready when it is hovered. The store keeps the result until the
 * next refresh. While this window runs an operation on an environment, its row
 * shows it as busy. A filter can hide the environments in some states.
 */
export class EnvironmentTree implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<undefined>()
  private readonly subscriptions: Array<{ dispose: () => unknown }>
  /** Fires when the environments or the operations of this window change. */
  readonly onDidChangeTreeData = this.changed.event

  constructor(
    private readonly store: EnvironmentStore,
    /** Paths of the workspace folders, to recognize the environment this window has open. */
    private readonly folders: () => readonly string[],
    private readonly operations: Pick<Operations, 'activity' | 'onDidChange'>,
    private readonly filter?: EnvironmentFilter,
  ) {
    this.subscriptions = [
      store.onDidChange(() => this.changed.fire(undefined)),
      operations.onDidChange(() => this.changed.fire(undefined)),
    ]
    if (filter !== undefined)
      this.subscriptions.push(filter.onDidChange(() => this.changed.fire(undefined)))
  }

  /** Whether the filter lets the view show an environment. */
  shows(node: EnvironmentNode) {
    return this.filter?.matches(shownState(node.environment, this.activity(node)).kind) ?? true
  }

  /**
   * Whether the filter hides every environment of the workspace: wt has
   * listed them all without an error, there is at least one, and the filter
   * shows none.
   */
  filtersAll() {
    const states = this.store.list()
    return states.some(({ environments = [] }) => environments.length > 0)
      && states.every(state => this.hidesAll(state))
  }

  /** Every environment of the workspace's repositories, in the order of the view, whether the filter shows it or not. */
  environments(): EnvironmentNode[] {
    return this.store.list().flatMap(({ repository, environments = [] }) => environments.map((environment): EnvironmentNode => ({ kind: 'environment', repository, environment })))
  }

  /** How an environment looks in the view, with its state and whether this window has it open. */
  describe(node: EnvironmentNode): EnvironmentDescription {
    const current = this.isCurrent(node.environment)
    const activity = this.activity(node)
    return {
      node,
      presentation: presentEnvironment(node.environment, current, activity),
      state: shownState(node.environment, activity),
      current,
    }
  }

  /**
   * The environment this window has open: the first one, in the order of the
   * view, whose worktree contains a workspace folder.
   */
  current(): EnvironmentNode | undefined {
    for (const { repository, environments = [] } of this.store.list()) {
      const environment = environments.find(candidate => this.isCurrent(candidate))
      if (environment !== undefined)
        return { kind: 'environment', repository, environment }
    }
    return undefined
  }

  /** What this window is doing to an environment, such as "stopping". */
  activity({ repository, environment }: EnvironmentNode) {
    return this.operations.activity(repository, environment.name)
  }

  /**
   * The parent of a row, so that `TreeView.reveal` can show environments and
   * their services and URLs. The other rows below an environment do not know
   * their parent, so they cannot be revealed.
   */
  getParent(node: Node): Node | undefined {
    switch (node.kind) {
      case 'environment': {
        const states = this.store.list()
        const state = states.find(candidate => candidate.repository.commonDir === node.repository.commonDir)
        return states.length > 1 && state !== undefined
          ? { kind: 'repository', state }
          : undefined
      }
      case 'service':
        return node.environment
      case 'url':
        return node.service
      case 'repository':
      case 'error':
      case 'failure':
      case 'retry':
      case 'volumes':
      case 'volume':
        return undefined
    }
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (node === undefined) {
      const states = this.store.list()
      return states.length === 1
        ? this.childrenOf(states[0])
        : states.filter(state => !this.hidesAll(state)).map(state => ({ kind: 'repository', state }))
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
      case 'retry':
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
      case 'retry':
        return retryItem(node)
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
   * services and volumes, so it waits for `wt info` when that has not
   * finished yet.
   */
  async resolveTreeItem(item: vscode.TreeItem, node: Node): Promise<vscode.TreeItem> {
    if (node.kind === 'environment') {
      const info = showsDetails(node.environment)
        ? await this.store.info(node.repository, node.environment.name)
        : undefined
      item.tooltip = renderTooltip(environmentTooltip(node.environment, info, this.activity(node)))
    }
    return item
  }

  dispose() {
    for (const subscription of this.subscriptions)
      subscription.dispose()
    this.changed.dispose()
  }

  /** Whether this window has the environment's worktree open. */
  private isCurrent({ path }: Environment) {
    return path !== null && this.folders().some(folder => contains(path, folder))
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
    const nodes = environments
      .map((environment): EnvironmentNode => ({ kind: 'environment', repository, environment }))
      .filter(node => this.shows(node))
    void this.prefetch(nodes)
    return nodes
  }

  /**
   * Runs `wt info` for the shown environments that have details, one after
   * the other, so that their tooltips do not wait for it. The store runs it
   * once per environment until the next refresh.
   */
  private async prefetch(nodes: readonly EnvironmentNode[]) {
    for (const node of nodes) {
      if (showsDetails(node.environment))
        await this.store.info(node.repository, node.environment.name)
    }
  }

  /** Whether a filter hides the whole repository: wt has listed its environments without an error, and the filter shows none of them. */
  private hidesAll({ repository, environments, error }: RepositoryState) {
    return this.filter?.active === true
      && error === undefined
      && environments !== undefined
      && !environments.some(environment => this.shows({ kind: 'environment', repository, environment }))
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
    const { current, presentation } = this.describe(node)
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
