import type { MainCheckout } from '../cli.js'
import type { EnvironmentNode, MainNode, ServiceNode } from '../tree.js'
import { describe, expect, it } from 'vitest'
import { copyButton, folderLink } from '../../test/tooltips.js'
import { container, environment, mainCheckout, markdown, treeFor } from '../../test/tree.js'
import { FakeMemento, ThemeColor, ThemeIcon, TreeItemCollapsibleState } from '../../test/vscode.js'
import { StateFilter } from '../filter.js'
import { EnvironmentTree } from '../tree.js'

/** A tree of the shop with one environment and this main checkout, which this window has these folders of open. */
async function shopTree(main: MainCheckout | Error = mainCheckout(), folders: string[] = [], environments = [
  environment(),
]) {
  const setup = await treeFor({ '/code/shop': environments }, folders, {}, { '/code/shop': main })
  const [node, ...rest] = await setup.tree.getChildren()
  return { ...setup, node, rest }
}

describe('the row of the main checkout', () => {
  it('comes first, with the branch, the state in its icon, and its services', async () => {
    const { tree, node, rest, details } = await shopTree()
    expect(node).toMatchObject({
      kind: 'main',
      main: mainCheckout(),
    })
    expect((rest as EnvironmentNode[]).map(({ environment: { name } }) => name)).toEqual(['feature/login'])
    const item = tree.getTreeItem(node)
    expect(item).toMatchObject({
      label: 'main',
      id: '/code/shop/.git:main',
      description: 'main checkout',
      accessibilityInformation: { label: 'main, running, main checkout' },
      collapsibleState: TreeItemCollapsibleState.Collapsed,
      contextValue: 'main.running.path',
      iconPath: new ThemeIcon('circle-filled', new ThemeColor('testing.iconPassed')),
    })
    const [service] = await tree.getChildren(node) as ServiceNode[]
    expect(service).toMatchObject({
      kind: 'service',
      id: '/code/shop/.git:main::service::shop-app-1',
      environment: node,
      label: 'app',
      target: { service: 'app' },
    })
    expect(tree.getParent(service)).toBe(node)
    expect(tree.getParent(node)).toBeUndefined()
    expect(details).not.toHaveBeenCalled()
  })

  it('has a tooltip with the path and the project, with links and copy buttons, and what the project is for', async () => {
    const { tree, node } = await shopTree()
    const value = markdown(tree.getTreeItem(node))
    expect(value).toContain('**main&nbsp;·&nbsp;main&nbsp;checkout**')
    expect(value).toContain(`Path:&nbsp;[/code/shop](${folderLink('/code/shop')})${copyButton('/code/shop', 'Path')}`)
    expect(value).toContain(`Compose&nbsp;project:&nbsp;shop${copyButton('shop', 'Compose project')}`)
    expect(value).toContain('New&nbsp;worktrees&nbsp;copy&nbsp;their&nbsp;volumes&nbsp;from&nbsp;this&nbsp;project.&nbsp;Start&nbsp;runs&nbsp;` docker compose up -d `&nbsp;here.')
  })

  it('starts collapsed and says so when this window has the main checkout open, but not a worktree inside it', async () => {
    const inside = environment({ path: '/code/shop/.worktrees/feature--login' })
    const current = await shopTree(mainCheckout(), ['/code/shop/src'], [inside])
    expect(current.tree.getTreeItem(current.node)).toMatchObject({
      description: 'main checkout · this window',
      collapsibleState: TreeItemCollapsibleState.Collapsed,
      contextValue: 'main.running.path.current',
    })
    const worktree = await shopTree(mainCheckout(), ['/code/shop/.worktrees/feature--login'], [
      inside,
      environment({ name: 'fix/cart', path: null }),
    ])
    expect(worktree.tree.getTreeItem(worktree.node)).toMatchObject({
      description: 'main checkout',
      contextValue: 'main.running.path',
    })
  })

  it('has nothing to expand without containers, and says that there is no project yet', async () => {
    const { tree, node } = await shopTree(mainCheckout({
      projectName: null,
      configFiles: [],
      dockerStatus: 'missing',
      containers: [],
    }))
    const item = tree.getTreeItem(node)
    expect(item).toMatchObject({
      collapsibleState: TreeItemCollapsibleState.None,
      contextValue: 'main.missing.path',
      iconPath: new ThemeIcon('warning', new ThemeColor('list.warningForeground')),
    })
    expect(markdown(item)).toContain('Compose&nbsp;project:&nbsp;none&nbsp;yet')
    expect(await tree.getChildren(node)).toEqual([])
  })

  it('shows why wt found no project below it', async () => {
    const error = 'Multiple Compose projects have containers in /code/shop: shop, shop-old.'
    const { tree, node } = await shopTree(mainCheckout({
      projectName: null,
      configFiles: [],
      dockerStatus: 'unknown',
      error,
      containers: [],
    }))
    expect(tree.getTreeItem(node)).toMatchObject({
      collapsibleState: TreeItemCollapsibleState.Collapsed,
      contextValue: 'main.unknown.path',
    })
    const [row] = await tree.getChildren(node)
    expect(tree.getTreeItem(row)).toMatchObject({
      label: 'Multiple Compose projects have containers in /code/shop: shop, shop-old.',
      id: '/code/shop/.git:main::no-project',
      contextValue: 'error',
    })
    expect(markdown(tree.getTreeItem(row))).toContain('**No&nbsp;main&nbsp;Compose&nbsp;project**')
  })

  it('shows as busy while this window runs an operation on it', async () => {
    const { tree, node, operations } = await shopTree()
    operations.set(':main:/code/shop', 'stopping')
    const item = tree.getTreeItem(node)
    expect(item).toMatchObject({
      contextValue: 'main.busy.path.operating',
      iconPath: new ThemeIcon('loading~spin', new ThemeColor('charts.blue')),
    })
    expect(markdown(item)).toContain('State:&nbsp;stopping')
  })

  it('gives way to why wt info --main failed', async () => {
    const { tree, node } = await shopTree(new Error('Cannot connect to the Docker daemon.'))
    expect(node).toMatchObject({ kind: 'error', id: '/code/shop/.git:main::failed', title: 'wt info --main failed' })
    expect(tree.getTreeItem(node).label).toBe('Cannot connect to the Docker daemon.')
  })

  it('is left out while wt ls fails', async () => {
    const { tree } = await treeFor({
      '/code/shop': new Error('.wt.yml is not valid YAML.'),
    }, [], {}, {
      '/code/shop': mainCheckout(),
    })
    expect((await tree.getChildren()).map(({ kind }) => kind)).toEqual(['error'])
  })

  it('belongs to its repository in a workspace with several', async () => {
    const { tree } = await treeFor({ '/code/shop': [], '/code/api': [] }, [], {}, {
      '/code/shop': mainCheckout(),
    })
    const [shop, api] = await tree.getChildren()
    const [main] = await tree.getChildren(shop) as MainNode[]
    expect(main.kind).toBe('main')
    expect(tree.getParent(main)).toEqual(shop)
    expect(await tree.getChildren(api)).toEqual([])
  })
})

describe('the row of the main checkout in a filtered view', () => {
  it('is never hidden', async () => {
    const { store, operations } = await treeFor({
      '/code/shop': [
        environment({ dockerStatus: 'stopped' }),
      ],
      '/code/api': [
        environment({ dockerStatus: 'stopped' }),
      ],
    }, [], {}, {
      '/code/shop': mainCheckout({
        dockerStatus: 'stopped',
        containers: [
          container({ state: 'exited', status: 'Exited (0) 1 hour ago' }),
        ],
      }),
    })
    const filter = new StateFilter(new FakeMemento())
    await filter.set(['running'])
    const tree = new EnvironmentTree(store, () => [], operations, filter)
    const [shop] = await tree.getChildren()
    expect((await tree.getChildren(shop)).map(({ kind }) => kind)).toEqual(['main'])
    tree.dispose()
  })
})
