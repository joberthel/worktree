import type { ServiceNode, VolumesNode } from '../tree.js'
import { describe, expect, it } from 'vitest'
import { copyButton } from '../../test/tooltips.js'
import { container, environmentTree, info, markdown } from '../../test/tree.js'
import { ThemeColor, ThemeIcon, TreeItemCollapsibleState } from '../../test/vscode.js'
import { WtError } from '../cli.js'

describe('environmentTree details', () => {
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

  it('knows where Compose finds each container from its number, and marks one-off containers, which it cannot reach', async () => {
    const { tree, node } = await environmentTree(info({
      containers: [
        container({
          name: 'wt-1a2b3c-feature--login-worker-1',
          service: 'worker',
          number: 1,
          urls: [],
        }),
        container({
          name: 'wt-1a2b3c-feature--login-worker-2',
          service: 'worker',
          number: 2,
          urls: [],
        }),
        container({
          name: 'wt-1a2b3c-feature--login-migration',
          number: null,
          oneOff: true,
          urls: [],
        }),
      ],
      volumes: {},
    }))
    const children = await tree.getChildren(node) as ServiceNode[]
    expect(children.map(child => child.target)).toEqual([
      { service: 'worker', index: 1 },
      { service: 'worker', index: 2 },
      undefined,
    ])
    expect(children.map(child => tree.getTreeItem(child).contextValue)).toEqual(['service.running', 'service.running', 'service.running.untargeted'])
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

  it('shows why the setup of a failed environment failed and a row that resets it, above its services', async () => {
    const { tree, node } = await environmentTree(info({
      status: 'failed',
      error: 'worktree.after_create hook failed (1): npm ERR!\nmissing script: seed',
      volumes: {},
    }), { status: 'failed' })
    const children = await tree.getChildren(node)
    expect(children.map(child => tree.getTreeItem(child).label)).toEqual([
      'worktree.after_create hook failed (1): npm ERR!',
      'Retry with wt reset',
      'app',
      'database',
    ])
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
    expect(tree.getTreeItem(children[1])).toMatchObject({
      id: '/code/shop/.git::feature/login::retry',
      collapsibleState: TreeItemCollapsibleState.None,
      contextValue: 'retry',
      iconPath: new ThemeIcon('history'),
      command: {
        command: 'wt.reset',
        title: 'Reset',
        arguments: [node],
      },
    })
    expect(await tree.getChildren(children[1])).toEqual([])
    expect(tree.getParent(children[1])).toBeUndefined()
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
})
