import type { EnvironmentNode } from '../tree.js'
import { describe, expect, it, vi } from 'vitest'
import { copyButton } from '../../test/tooltips.js'
import { environment, environmentTree, info, markdown, treeFor } from '../../test/tree.js'
import { ThemeColor, ThemeIcon, TreeItemCollapsibleState } from '../../test/vscode.js'
import { WtError } from '../cli.js'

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
    const { tree } = await treeFor({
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
      contextValue: 'environment.running.path.url.current',
      iconPath: new ThemeIcon('circle-filled', new ThemeColor('testing.iconPassed')),
    })
    expect(item.tooltip).toBeUndefined()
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
    expect(details.mock.calls.map(([name]) => name)).toEqual(['feature/login'])
  })

  it('runs wt info for the shown environments one after the other, once the view lists them, and the tooltip reuses it', async () => {
    const { tree, details } = await treeFor({
      '/code/shop': [
        environment(),
        environment({ name: 'feature/checkout', branch: 'feature/checkout' }),
      ],
    }, ['/code/shop'], {
      'feature/login': info(),
      'feature/checkout': info(),
    })
    let finish = () => {}
    details.mockImplementationOnce(async () => new Promise((resolve) => {
      finish = () => resolve(info())
    }))
    const [login] = await tree.getChildren()
    expect(details.mock.calls.map(([name]) => name)).toEqual(['feature/login'])
    finish()
    await vi.waitFor(() => expect(details.mock.calls.map(([name]) => name)).toEqual(['feature/login', 'feature/checkout']))
    await tree.resolveTreeItem(tree.getTreeItem(login), login)
    expect(details).toHaveBeenCalledTimes(2)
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

  it('loads the tooltip of an environment when it is hovered, and reuses what wt info reported', async () => {
    const { tree, node, details } = await environmentTree()
    const item = tree.getTreeItem(node)
    await expect(tree.resolveTreeItem(item, node)).resolves.toBe(item)
    const value = markdown(item)
    expect(value).toContain('**feature/login**\n\n')
    expect(value).toContain(`Volumes:&nbsp;db-data${copyButton('wt-1a2b3c-feature--login-0f8e2c1a', 'Docker volume')}  \n`)
    expect(value).toContain('\n---\n\n<span style="color:var(--vscode-testing-iconPassed);">$(circle-filled)</span> app:&nbsp;Up&nbsp;2&nbsp;hours&nbsp;\\(healthy\\)')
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

  it('tells VS Code when the environments or the operations of this window change until it is disposed', async () => {
    const { store, tree, operations } = await treeFor({ '/code/shop': [] })
    const listener = vi.fn()
    tree.onDidChangeTreeData(listener)
    await store.refresh()
    operations.set('feature/login', 'stopping')
    expect(listener.mock.calls).toEqual([
      [undefined],
      [undefined],
    ])
    tree.dispose()
    await store.refresh()
    operations.set('feature/login')
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('shows an environment as busy while this window runs an operation on it', async () => {
    const { tree, node, operations } = await environmentTree(info(), { url: null })
    operations.set('feature/login', 'stopping')
    const item = tree.getTreeItem(node)
    expect(item).toMatchObject({
      accessibilityInformation: { label: 'feature/login, stopping' },
      collapsibleState: TreeItemCollapsibleState.Collapsed,
      contextValue: 'environment.busy.path.operating',
      iconPath: new ThemeIcon('loading~spin', new ThemeColor('charts.blue')),
    })
    await tree.resolveTreeItem(item, node)
    expect(markdown(item)).toContain('State:&nbsp;stopping')
    expect(tree.activity(node)).toBe('stopping')
  })
})
