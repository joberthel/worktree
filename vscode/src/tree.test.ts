import type { Container, Environment, EnvironmentInfo } from './cli.js'
import type { Repository } from './repositories.js'
import type { EnvironmentNode, ServiceNode, VolumesNode } from './tree.js'
import { describe, expect, it, vi } from 'vitest'
import { copyButton } from '../test/tooltips.js'
import { MarkdownString, ThemeColor, ThemeIcon, TreeItemCollapsibleState } from '../test/vscode.js'
import { WtError } from './cli.js'
import { EnvironmentStore } from './store.js'
import { EnvironmentTree } from './tree.js'

function repository(name: string): Repository {
  return {
    commonDir: `/code/${name}/.git`,
    name,
    cwd: `/code/${name}`,
    folders: [`/code/${name}`, `/code/worktrees/${name}`],
  }
}

function environment(overrides: Partial<Environment> = {}): Environment {
  return {
    name: 'feature/login',
    branch: 'feature/login',
    path: '/code/worktrees/feature--login',
    status: 'ready',
    dockerStatus: 'running',
    projectName: 'wt-1a2b3c-feature--login',
    url: 'https://feature--login.orb.local',
    ...overrides,
  }
}

function container(overrides: Partial<Container> = {}): Container {
  return {
    name: 'wt-1a2b3c-feature--login-app-1',
    service: 'app',
    state: 'running',
    status: 'Up 2 hours (healthy)',
    hostname: 'app.wt-1a2b3c-feature--login.orb.local',
    urls: ['https://feature--login.orb.local', 'https://admin.feature--login.orb.local'],
    ports: [
      {
        hostIp: '0.0.0.0',
        hostPort: 55001,
        containerPort: 80,
        protocol: 'tcp',
        address: 'localhost:55001',
      },
    ],
    ...overrides,
  }
}

function info(overrides: Partial<EnvironmentInfo> = {}): EnvironmentInfo {
  return {
    name: 'feature/login',
    branch: 'feature/login',
    path: '/code/worktrees/feature--login',
    status: 'ready',
    projectName: 'wt-1a2b3c-feature--login',
    error: null,
    host: null,
    containers: [
      container(),
      container({
        name: 'wt-1a2b3c-feature--login-database-1',
        service: 'database',
        hostname: null,
        urls: [],
        ports: [],
      }),
    ],
    volumes: {
      'db-data': 'wt-1a2b3c-feature--login-0f8e2c1a',
    },
    ...overrides,
  }
}

/**
 * A tree over a store whose `wt ls` answers from `results`, by repository
 * folder, and whose `wt info` answers from `infos`, by environment name.
 */
async function treeFor(results: Record<string, Environment[] | Error>, folders: string[] = [], infos: Record<string, EnvironmentInfo | Error> = {}) {
  const details = vi.fn(async (name: string) => {
    const result = infos[name]
    if (result instanceof Error)
      throw result
    return result
  })
  const store = new EnvironmentStore({
    list: async (cwd) => {
      const result = results[cwd]
      if (result instanceof Error)
        throw result
      return result
    },
    info: details,
  })
  store.setRepositories(Object.keys(results).map(cwd => repository(cwd.split('/').at(-1) as string)))
  await store.refresh()
  return {
    store,
    details,
    tree: new EnvironmentTree(store, () => folders),
  }
}

/** A tree with one environment and what `wt info` reports for it. */
async function environmentTree(details: EnvironmentInfo | Error = info(), overrides: Partial<Environment> = {}) {
  const setup = await treeFor({
    '/code/shop': [
      environment(overrides),
    ],
  }, [], { 'feature/login': details })
  const [node] = await setup.tree.getChildren()
  return { ...setup, node: node as EnvironmentNode }
}

/** The Markdown of an item's tooltip. */
function markdown(item: { tooltip?: unknown }) {
  expect(item.tooltip).toBeInstanceOf(MarkdownString)
  return (item.tooltip as MarkdownString).value
}

describe('environmentTree', () => {
  it('lists the environments at the top when the workspace has one repository', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment(),
        environment({ name: 'fix/cart' }),
      ],
    })
    expect((await tree.getChildren()).map(node => (node as EnvironmentNode).environment.name)).toEqual(['feature/login', 'fix/cart'])
  })

  it('groups the environments by repository when the workspace has several', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment(),
      ],
      '/code/api': [],
    })
    const [shop, api] = await tree.getChildren()
    expect(await tree.getChildren(shop)).toHaveLength(1)
    expect(await tree.getChildren(api)).toEqual([])
    const item = tree.getTreeItem(shop)
    expect(item).toMatchObject({
      label: 'shop',
      id: '/code/shop/.git',
      collapsibleState: TreeItemCollapsibleState.Expanded,
      tooltip: '/code/shop\n/code/worktrees/shop',
      contextValue: 'repository',
    })
    expect(item.iconPath).toEqual(new ThemeIcon('repo'))
  })

  it('shows why wt ls failed', async () => {
    const { tree } = await treeFor({
      '/code/shop': new WtError('invalid_config', '.wt.yml is not valid YAML.\nline 3: unexpected key'),
    })
    const [node] = await tree.getChildren()
    const item = tree.getTreeItem(node)
    expect(item).toMatchObject({
      label: '.wt.yml is not valid YAML.',
      id: '/code/shop/.git::error',
      contextValue: 'error',
      iconPath: new ThemeIcon('error', new ThemeColor('list.errorForeground')),
    })
    expect(markdown(item)).toBe(`**wt&nbsp;ls&nbsp;failed**\n\n.wt.yml&nbsp;is&nbsp;not&nbsp;valid&nbsp;YAML.\n\nline&nbsp;3:&nbsp;unexpected&nbsp;key${copyButton('.wt.yml is not valid YAML.\nline 3: unexpected key', 'Message')}  \n`)
    expect(await tree.getChildren(node)).toEqual([])
  })

  it('describes an environment and expands the one this window has open', async () => {
    const { tree, details } = await treeFor({
      '/code/shop': [
        environment(),
      ],
    }, ['/code/worktrees/feature--login/vendor'])
    const [node] = await tree.getChildren()
    const item = tree.getTreeItem(node)
    expect(item).toMatchObject({
      label: 'feature/login',
      id: '/code/shop/.git::feature/login',
      description: 'this window',
      accessibilityInformation: { label: 'feature/login, running, this window' },
      collapsibleState: TreeItemCollapsibleState.Expanded,
      contextValue: 'environment.running',
      iconPath: new ThemeIcon('circle-filled', new ThemeColor('testing.iconPassed')),
    })
    expect(item.tooltip).toBeUndefined()
    expect(details).not.toHaveBeenCalled()
  })

  it('collapses the other environments, and one that is being set up has nothing to expand', async () => {
    const { tree, details } = await treeFor({
      '/code/shop': [
        environment(),
        environment({ name: 'feature/checkout', status: 'creating', dockerStatus: 'missing' }),
      ],
    }, ['/code/shop'])
    const [other, creating] = await tree.getChildren()
    expect(tree.getTreeItem(other).collapsibleState).toBe(TreeItemCollapsibleState.Collapsed)
    expect(tree.getTreeItem(creating).collapsibleState).toBe(TreeItemCollapsibleState.None)
    expect(await tree.getChildren(creating)).toEqual([])
    expect(details).not.toHaveBeenCalled()
  })

  it('draws an environment in an unknown state without a theme color', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment({ dockerStatus: 'paused', path: null }),
      ],
    }, ['/code/shop'])
    const item = tree.getTreeItem((await tree.getChildren())[0])
    expect(item.iconPath).toEqual(new ThemeIcon('question'))
    expect(item.description).toBe('feature--login.orb.local')
  })

  it('lists the services of an environment, then its volumes', async () => {
    const { tree, node, details } = await environmentTree()
    const children = await tree.getChildren(node)
    expect(details).toHaveBeenCalledWith('feature/login', '/code/shop')
    expect(children.map(child => tree.getTreeItem(child).label)).toEqual(['app', 'database', 'Volumes'])
    const app = tree.getTreeItem(children[0])
    expect(app).toMatchObject({
      id: '/code/shop/.git::feature/login::service::wt-1a2b3c-feature--login-app-1',
      description: 'localhost:55001',
      accessibilityInformation: { label: 'app, Up 2 hours (healthy), localhost:55001' },
      collapsibleState: TreeItemCollapsibleState.Expanded,
      contextValue: 'service.running.url',
      iconPath: new ThemeIcon('circle-filled', new ThemeColor('testing.iconPassed')),
    })
    expect(markdown(app)).toContain(`Container:&nbsp;wt-1a2b3c-feature--login-app-1${copyButton('wt-1a2b3c-feature--login-app-1', 'Container')}  \n`)
    expect(tree.getTreeItem(children[1])).toMatchObject({
      id: '/code/shop/.git::feature/login::service::wt-1a2b3c-feature--login-database-1',
      description: '',
      collapsibleState: TreeItemCollapsibleState.None,
      contextValue: 'service.running',
    })
    expect(await tree.getChildren(children[1])).toEqual([])
  })

  it('tells the containers of one service apart', async () => {
    const { tree, node } = await environmentTree(info({
      containers: [
        container({ name: 'wt-1a2b3c-feature--login-worker-1', service: 'worker', urls: [] }),
        container({ name: 'wt-1a2b3c-feature--login-worker-2', service: 'worker', urls: [] }),
      ],
      volumes: {},
    }))
    const children = await tree.getChildren(node)
    expect(children.map(child => tree.getTreeItem(child).label)).toEqual(['worker-1', 'worker-2'])
    expect((children[1] as ServiceNode).environment).toBe(node)
  })

  it('lists the URLs of a service, and clicking one opens it', async () => {
    const { tree, node } = await environmentTree()
    const [app] = await tree.getChildren(node)
    const urls = await tree.getChildren(app)
    const items = urls.map(url => tree.getTreeItem(url))
    expect(items.map(item => item.label)).toEqual(['https://feature--login.orb.local', 'https://admin.feature--login.orb.local'])
    expect(items[1]).toMatchObject({
      id: '/code/shop/.git::feature/login::service::wt-1a2b3c-feature--login-app-1::url::1',
      contextValue: 'url',
      iconPath: new ThemeIcon('globe'),
      command: {
        command: 'wt.openInBrowser',
        title: 'Open in Browser',
        arguments: [urls[1]],
      },
    })
    expect(markdown(items[1])).toBe(`**app**\n\nURL:&nbsp;[https://admin.feature--login.orb.local](https://admin.feature--login.orb.local)${copyButton('https://admin.feature--login.orb.local', 'URL')}  \n`)
    expect(await tree.getChildren(urls[0])).toEqual([])
  })

  it('lists the volumes with the name from the Compose file and the Docker volume', async () => {
    const { tree, node } = await environmentTree(info({
      volumes: {
        'db-data': 'wt-1a2b3c-feature--login-0f8e2c1a',
        'search-data': 'wt-1a2b3c-feature--login-77b1d04e',
      },
    }))
    const volumes = (await tree.getChildren(node)).at(-1) as VolumesNode
    expect(tree.getTreeItem(volumes)).toMatchObject({
      label: 'Volumes',
      id: '/code/shop/.git::feature/login::volumes',
      description: '2',
      collapsibleState: TreeItemCollapsibleState.Collapsed,
      contextValue: 'volumes',
      iconPath: new ThemeIcon('database'),
    })
    const [first] = await tree.getChildren(volumes)
    const item = tree.getTreeItem(first)
    expect(item).toMatchObject({
      label: 'db-data',
      id: '/code/shop/.git::feature/login::volumes::db-data',
      description: 'wt-1a2b3c-feature--login-0f8e2c1a',
      collapsibleState: TreeItemCollapsibleState.None,
      contextValue: 'volume',
      iconPath: new ThemeIcon('database'),
    })
    expect(markdown(item)).toBe(`**db-data**\n\nDocker&nbsp;volume:&nbsp;wt-1a2b3c-feature--login-0f8e2c1a${copyButton('wt-1a2b3c-feature--login-0f8e2c1a', 'Docker volume')}  \n`)
    expect(await tree.getChildren(first)).toEqual([])
  })

  it('leaves out the volumes row when the environment has no volumes', async () => {
    const { tree, node } = await environmentTree(info({ containers: [], volumes: {} }))
    expect(await tree.getChildren(node)).toEqual([])
  })

  it('shows why the setup of a failed environment failed, above its services', async () => {
    const { tree, node } = await environmentTree(info({
      status: 'failed',
      error: 'worktree.after_create hook failed (1): npm ERR!\nmissing script: seed',
      volumes: {},
    }), { status: 'failed' })
    const children = await tree.getChildren(node)
    expect(children.map(child => tree.getTreeItem(child).label)).toEqual(['worktree.after_create hook failed (1): npm ERR!', 'app', 'database'])
    const item = tree.getTreeItem(children[0])
    expect(item).toMatchObject({
      id: '/code/shop/.git::feature/login::failure',
      collapsibleState: TreeItemCollapsibleState.None,
      contextValue: 'failure',
      iconPath: new ThemeIcon('error', new ThemeColor('list.errorForeground')),
    })
    expect(markdown(item)).toContain('**Setup&nbsp;failed**\n\n')
    expect(markdown(item)).toContain(copyButton('worktree.after_create hook failed (1): npm ERR!\nmissing script: seed', 'Message'))
    expect(await tree.getChildren(children[0])).toEqual([])
  })

  it('shows why wt info failed below the environment', async () => {
    const { tree, node } = await environmentTree(new WtError('command_failed', 'docker ps failed (1): Cannot connect to the Docker daemon'))
    const [child] = await tree.getChildren(node)
    const item = tree.getTreeItem(child)
    expect(item).toMatchObject({
      label: 'docker ps failed (1): Cannot connect to the Docker daemon',
      id: '/code/shop/.git::feature/login::error',
      contextValue: 'error',
    })
    expect(markdown(item)).toContain('**wt&nbsp;info&nbsp;failed**\n\n')
  })

  it('loads the tooltip of an environment when it is hovered, and reuses what wt info reported', async () => {
    const { tree, node, details } = await environmentTree()
    const item = tree.getTreeItem(node)
    await expect(tree.resolveTreeItem(item, node)).resolves.toBe(item)
    const value = markdown(item)
    expect(value).toContain('**feature/login**\n\n')
    expect(value).toContain(`Volumes:&nbsp;db-data${copyButton('wt-1a2b3c-feature--login-0f8e2c1a', 'Docker volume')}  \n`)
    expect(value).toContain('\n---\n\n$(circle-filled) app:&nbsp;Up&nbsp;2&nbsp;hours&nbsp;\\(healthy\\)')
    await tree.getChildren(node)
    expect(details).toHaveBeenCalledTimes(1)
  })

  it('does not run wt info for the tooltip of an environment that is being set up', async () => {
    const { tree, node, details } = await environmentTree(info(), { status: 'resetting' })
    const item = tree.getTreeItem(node)
    await tree.resolveTreeItem(item, node)
    expect(markdown(item)).toContain('State:&nbsp;resetting')
    expect(details).not.toHaveBeenCalled()
  })

  it('leaves the items of other rows as they are when they are resolved', async () => {
    const { tree, node } = await environmentTree()
    const [app] = await tree.getChildren(node)
    const item = tree.getTreeItem(app)
    const { tooltip } = item
    await expect(tree.resolveTreeItem(item, app)).resolves.toBe(item)
    expect(item.tooltip).toBe(tooltip)
  })

  it('tells VS Code when the environments change until it is disposed', async () => {
    const { store, tree } = await treeFor({ '/code/shop': [] })
    const listener = vi.fn()
    tree.onDidChangeTreeData(listener)
    await store.refresh()
    expect(listener).toHaveBeenCalledWith(undefined)
    tree.dispose()
    await store.refresh()
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
