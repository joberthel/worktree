import type { EnvironmentState, EnvironmentStateKind } from '../../src/environment-state.js'
import type { Container, Environment, EnvironmentInfo, MainCheckout } from './cli.js'
import type { ComposeTarget } from './details.js'
import type { EnvironmentPresentation, Icon } from './environments.js'
import type { Link } from './linked.js'
import type { Operations } from './operations.js'
import type { Repository } from './repositories.js'
import type { EnvironmentStore, InfoResult, RepositoryState } from './store.js'
import type { Tooltip } from './tooltip.js'
import * as vscode from 'vscode'
import { itemCommands } from './commands.js'
import { firstLine, listContainers, messageTooltip, presentContainer, urlTooltip, volumeTooltip } from './details.js'
import { contains, environmentTooltip, presentEnvironment, shownState, showsDetails } from './environments.js'
import { linkDescription, linkItem, linkLines, linkOf } from './linked.js'
import { mainOperationName, mainTooltip, presentMain } from './main-checkout.js'
import { renderTooltip } from './markdown.js'

export interface RepositoryNode { kind: 'repository', state: RepositoryState }
export interface EnvironmentNode { kind: 'environment', repository: Repository, environment: Environment }
/** The main checkout of a repository, which wt does not manage, and its Compose project. */
export interface MainNode { kind: 'main', repository: Repository, main: MainCheckout }
/** What a service belongs to: an environment, or the main checkout. */
export type ComposeOwner = EnvironmentNode | MainNode
/** Why `wt ls` failed for a repository, or `wt info` for an environment. */
export interface ErrorNode { kind: 'error', id: string, title: string, error: Error }
/** Why the last create or reset of an environment failed. */
export interface FailureNode { kind: 'failure', id: string, message: string }
/** The first row below a worktree of a linked pair, which leads to the other worktree. */
export interface LinkNode { kind: 'link', id: string, environment: EnvironmentNode, link: Link }
/** The row below the failure of an environment that resets it. */
export interface RetryNode { kind: 'retry', id: string, environment: EnvironmentNode }
/**
 * A container of an environment or of the main checkout. `target` is where `docker compose logs` and
 * `exec` find it, and undefined for a one-off container of `docker compose run`.
 */
export interface ServiceNode { kind: 'service', id: string, environment: ComposeOwner, container: Container, label: string, target: ComposeTarget | undefined }
export interface UrlNode { kind: 'url', id: string, service: ServiceNode, url: string }
/** The volumes of an environment, as pairs of the name in the Compose file and the Docker volume. */
export interface VolumesNode { kind: 'volumes', id: string, volumes: Array<[name: string, volume: string]> }
export interface VolumeNode { kind: 'volume', id: string, name: string, volume: string }

export type Node
  = | RepositoryNode
    | MainNode
    | EnvironmentNode
    | LinkNode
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

/** The ID of the row of the main checkout, which no environment row can have, as theirs continue with `::`. */
function mainId({ commonDir }: Repository) {
  return `${commonDir}:main`
}

function ownerId(owner: ComposeOwner) {
  return owner.kind === 'main'
    ? mainId(owner.repository)
    : environmentId(owner)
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

/** The service rows of an environment or of the main checkout. */
function serviceNodes(owner: ComposeOwner, info: Pick<EnvironmentInfo, 'containers' | 'projectName'>): Node[] {
  const id = ownerId(owner)
  return listContainers(info).map(({ container, label, target }) => ({
    kind: 'service',
    id: `${id}::service::${container.name}`,
    environment: owner,
    container,
    label,
    target,
  }))
}

/** The rows below an environment: why its setup failed and the row that retries it, its services, and its volumes. */
function detailNodes(environment: EnvironmentNode, info: EnvironmentInfo): Node[] {
  const id = environmentId(environment)
  const volumes = Object.entries(info.volumes)
  const nodes = serviceNodes(environment, info)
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

/** The rows below the main checkout: why wt found no project, and the services of the project. */
function mainChildren(node: MainNode): Node[] {
  const { main } = node
  const nodes = serviceNodes(node, main)
  if (main.error !== null) {
    nodes.unshift({
      kind: 'error',
      id: `${mainId(node.repository)}::no-project`,
      title: 'No main Compose project',
      error: new Error(main.error),
    })
  }
  return nodes
}

/**
 * The environments of the workspace's repositories, grouped by repository when
 * there are several. Each repository starts with its main checkout, which
 * `wt info --main` reports, with the services of its Compose project below
 * it, and which the filter never hides. Below each environment are its services with their URLs,
 * and its volumes. They come from `wt info`, which runs when the environment
 * is expanded or hovered, and the store keeps its result until the next
 * refresh. While this window runs an operation on an environment, its row
 * shows it as busy. A filter can hide the environments in some states, but
 * neither the main checkouts nor the repositories. A worktree of a linked
 * pair names the other repository, and its first row leads to the other
 * worktree.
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

  /** Every environment of the workspace's repositories, in the order of the view, whether the filter shows it or not. */
  environments(): EnvironmentNode[] {
    return this.store.list().flatMap(({ repository, environments = [] }) => environments.map((environment): EnvironmentNode => ({ kind: 'environment', repository, environment })))
  }

  /** How an environment looks in the view, with its state and whether this window has it open. */
  describe(node: EnvironmentNode): EnvironmentDescription {
    const current = this.isCurrent(node.environment)
    const activity = this.activity(node)
    const link = linkOf(node.environment)
    return {
      node,
      presentation: presentEnvironment(node.environment, current, activity, link === undefined
        ? undefined
        : linkDescription(this.store.list(), link)),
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

  /** What this window is doing to an environment, or to the worktree linked to it, such as "stopping". */
  activity({ repository, environment }: EnvironmentNode) {
    return this.operations.activity(repository, environment.name)
  }

  /**
   * The tooltip of an environment, for its row and the status bar item, with
   * the other worktree of a linked pair and what `wt info` reported, if given.
   */
  tooltip(node: EnvironmentNode, info?: InfoResult): Tooltip {
    const link = linkOf(node.environment)
    return environmentTooltip(node.environment, info, this.activity(node), link === undefined
      ? []
      : linkLines(this.store.list(), link))
  }

  /**
   * The parent of a row, so that `TreeView.reveal` can show environments and
   * their services and URLs. The other rows below an environment do not know
   * their parent, so they cannot be revealed.
   */
  getParent(node: Node): Node | undefined {
    switch (node.kind) {
      case 'main':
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
      case 'link':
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
        : states.map(state => ({ kind: 'repository', state }))
    }
    switch (node.kind) {
      case 'repository':
        return this.childrenOf(node.state)
      case 'main':
        return mainChildren(node)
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
      case 'link':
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
      case 'main':
        return this.mainItem(node)
      case 'environment':
        return this.environmentItem(node)
      case 'link':
        return linkItem(this.store.list(), node)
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
   * services and volumes, so it waits for `wt info`, which runs only now or
   * when the environment is expanded.
   */
  async resolveTreeItem(item: vscode.TreeItem, node: Node): Promise<vscode.TreeItem> {
    if (node.kind === 'environment') {
      const info = showsDetails(node.environment)
        ? await this.store.info(node.repository, node.environment.name)
        : undefined
      item.tooltip = renderTooltip(this.tooltip(node, info))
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

  private childrenOf({ repository, environments = [], error, main }: RepositoryState): Node[] {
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
    return [
      ...this.mainNodes(repository, main),
      ...environments
        .map((environment): EnvironmentNode => ({ kind: 'environment', repository, environment }))
        .filter(node => this.shows(node)),
    ]
  }

  /** The row of the main checkout, or why `wt info --main` failed, once it has answered. */
  private mainNodes(repository: Repository, main: RepositoryState['main']): Node[] {
    if (main === undefined)
      return []
    return main instanceof Error
      ? [
          {
            kind: 'error',
            id: `${mainId(repository)}::failed`,
            title: 'wt info --main failed',
            error: main,
          },
        ]
      : [
          { kind: 'main', repository, main },
        ]
  }

  /**
   * Whether this window has the main checkout open: a workspace folder is
   * inside it, but not inside a worktree, which can be inside the main
   * checkout too.
   */
  private isMainCurrent({ main }: MainNode) {
    const worktrees = this.environments().flatMap(({ environment: { path } }) => path === null
      ? []
      : [path])
    return this.folders().some(folder => contains(main.path, folder) && !worktrees.some(path => contains(path, folder)))
  }

  /**
   * The row of the main checkout. It starts expanded when this window has it
   * open, like an environment, and has nothing to expand without containers
   * or an error. Its tooltip needs no `wt info`, so it comes with the row.
   */
  private mainItem(node: MainNode) {
    const current = this.isMainCurrent(node)
    const activity = this.operations.activity(node.repository, mainOperationName(node.main))
    const presentation = presentMain(node.main, current, activity)
    const collapsibleState = mainChildren(node).length === 0
      ? vscode.TreeItemCollapsibleState.None
      : current
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed
    const item = new vscode.TreeItem(presentation.label, collapsibleState)
    item.id = mainId(node.repository)
    item.description = presentation.description
    item.accessibilityInformation = { label: presentation.accessibilityLabel }
    item.iconPath = themeIcon(presentation.icon)
    item.contextValue = presentation.contextValue
    item.tooltip = renderTooltip(mainTooltip(node.main, activity))
    return item
  }

  /** The row that leads to the other worktree of a linked pair, or none. */
  private linkNodes(node: EnvironmentNode): Node[] {
    const link = linkOf(node.environment)
    return link === undefined
      ? []
      : [
          {
            kind: 'link',
            id: `${environmentId(node)}::link`,
            environment: node,
            link,
          },
        ]
  }

  /**
   * The row of the other worktree of a linked pair comes first. An
   * environment that is being set up has nothing else below it.
   */
  private async environmentChildren(node: EnvironmentNode): Promise<Node[]> {
    const links = this.linkNodes(node)
    if (!showsDetails(node.environment))
      return links
    const info = await this.store.info(node.repository, node.environment.name)
    return [
      ...links,
      ...info instanceof Error
        ? [
            {
              kind: 'error',
              id: `${environmentId(node)}::error`,
              title: 'wt info failed',
              error: info,
            } satisfies ErrorNode,
          ]
        : detailNodes(node, info),
    ]
  }

  /**
   * The environment this window has open starts expanded, and one that is
   * being set up cannot be expanded, unless it is linked to another
   * worktree. Its tooltip comes from `resolveTreeItem`.
   */
  private environmentItem(node: EnvironmentNode) {
    const { current, presentation } = this.describe(node)
    const collapsibleState = !showsDetails(node.environment) && linkOf(node.environment) === undefined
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
