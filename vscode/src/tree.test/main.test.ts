import type { MainCheckout } from '../cli.js'
import type { EnvironmentNode, MainNode, ServiceNode } from '../tree.js'
import { describe, expect, it } from 'vitest'
import { copyButton, folderLink } from '../../test/tooltips.js'
import { environment, mainCheckout, markdown, treeFor } from '../../test/tree.js'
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
      description: '',
      accessibilityInformation: { label: 'main, main checkout, running' },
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
      description: 'this window',
      collapsibleState: TreeItemCollapsibleState.Collapsed,
      contextValue: 'main.running.path.current',
    })
    const worktree = await shopTree(mainCheckout(), ['/code/shop/.worktrees/feature--login'], [
      inside,
      environment({ name: 'fix/cart', path: null }),
    ])
    expect(worktree.tree.getTreeItem(worktree.node)).toMatchObject({
      description: '',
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
  const stopped = environment({ dockerStatus: 'stopped' })

  /** A tree over these repositories and main checkouts, filtered to the running rows, which keeps the repositories without one unless told otherwise. */
  async function filtered(results: Parameters<typeof treeFor>[0], mains: Parameters<typeof treeFor>[3], showsEmptyRepositories = true) {
    const { store, operations } = await treeFor(results, [], {}, mains)
    const filter = new StateFilter(new FakeMemento())
    await filter.set(['running'], showsEmptyRepositories)
    const tree = new EnvironmentTree(store, () => [], operations, filter)
    return { filter, operations, tree }
  }

  it('is shown while the filter names its state, also the busy state of an operation on it', async () => {
    const { filter, operations, tree } = await filtered({
      '/code/shop': [stopped],
    }, {
      '/code/shop': mainCheckout(),
    })
    expect((await tree.getChildren()).map(({ kind }) => kind)).toEqual(['main'])
    operations.set(':main:/code/shop', 'stopping')
    expect(await tree.getChildren()).toEqual([])
    await filter.set(['busy'])
    expect((await tree.getChildren()).map(({ kind }) => kind)).toEqual(['main'])
    tree.dispose()
  })

  it('hides the main checkout in a state that the filter does not name, and then the repository when the filter says so', async () => {
    const results = {
      '/code/shop': [stopped],
      '/code/api': [stopped],
      '/code/docs': [],
    }
    const mains = {
      '/code/shop': mainCheckout({ dockerStatus: 'stopped' }),
      '/code/api': mainCheckout({ path: '/code/api', projectDirectory: '/code/api' }),
      '/code/docs': new Error('wt info --main failed'),
    }
    const kept = await filtered(results, mains)
    const [shop, api, docs] = await kept.tree.getChildren()
    expect(await kept.tree.getChildren(shop)).toEqual([])
    expect((await kept.tree.getChildren(api)).map(({ kind }) => kind)).toEqual(['main'])
    expect(await kept.tree.getChildren(docs)).toMatchObject([
      { kind: 'error', title: 'wt info --main failed' },
    ])
    expect(kept.tree.filtersAll()).toBe(false)
    const hidden = await filtered(results, mains, false)
    expect((await hidden.tree.getChildren()).map(node => node.kind === 'repository' && node.state.repository.name)).toEqual(['api', 'docs'])
  })

  it('counts for whether the filter hides every row', async () => {
    const { filter, tree } = await filtered({ '/code/shop': [] }, {
      '/code/shop': mainCheckout({ dockerStatus: 'stopped' }),
    })
    expect(tree.filtersAll()).toBe(true)
    await filter.set(['stopped'])
    expect(tree.filtersAll()).toBe(false)
  })
})

describe('the main checkout of a nested repository', () => {
  const plugin = mainCheckout({ path: '/code/shop/custom/plugins/SwagExample', projectDirectory: '/code/shop' })

  it('has no row, because its project runs in the host checkout, whose repository shows it', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment(),
      ],
    }, [], {}, { '/code/shop': plugin })
    expect((await tree.getChildren()).map(({ kind }) => kind)).toEqual(['environment'])
  })

  it('counts neither for a repository nor for the whole view in a filtered view', async () => {
    const { store, operations } = await treeFor({ '/code/shop': [] }, [], {}, {
      '/code/shop': mainCheckout({ ...plugin, dockerStatus: 'stopped' }),
    })
    const filter = new StateFilter(new FakeMemento())
    await filter.set(['running'], false)
    const tree = new EnvironmentTree(store, () => [], operations, filter)
    expect(await tree.getChildren()).toEqual([])
    expect(tree.filtersAll()).toBe(false)
  })
})
