import type { EnvironmentNode, UrlNode, VolumesNode } from '../tree.js'
import { describe, expect, it } from 'vitest'
import { environment, environmentTree, info, repository, treeFor } from '../../test/tree.js'
import { FakeTreeView } from '../../test/vscode.js'
import { WtError } from '../cli.js'

describe('environmentTree current', () => {
  it('finds the first environment, in the order of the view, whose worktree contains a workspace folder', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment({ name: 'fix/cart', path: '/code/worktrees/fix--cart' }),
      ],
      '/code/api': [
        environment({ name: 'feature/login' }),
        environment({ name: 'feature/login-2', path: '/code/worktrees/feature--login/nested' }),
      ],
    }, ['/code/worktrees/feature--login/nested/src'])
    expect(tree.current()).toEqual({
      kind: 'environment',
      repository: repository('api'),
      environment: environment({ name: 'feature/login' }),
    })
  })

  it('finds none when no worktree contains a workspace folder', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment({ path: null }),
      ],
      '/code/api': new WtError('invalid_config', '.wt.yml is not valid YAML.'),
    }, ['/code/shop'])
    expect(tree.current()).toBeUndefined()
  })
})

describe('environmentTree getParent', () => {
  it('finds the parents of environments, services and URLs, so that they can be revealed', async () => {
    const { tree, node } = await environmentTree()
    expect(tree.getParent(node)).toBeUndefined()
    const [app] = await tree.getChildren(node)
    const [url] = await tree.getChildren(app)
    expect(tree.getParent(app)).toBe(node)
    expect(tree.getParent(url)).toBe((url as UrlNode).service)
  })

  it('has no parent for the repositories and for the rows that do not know theirs', async () => {
    const { tree, node } = await environmentTree(info({ status: 'failed', error: 'worktree.after_create hook failed (1)' }))
    const children = await tree.getChildren(node)
    const volumes = children.at(-1) as VolumesNode
    const [volume] = await tree.getChildren(volumes)
    const failed = await treeFor({
      '/code/shop': new WtError('invalid_config', '.wt.yml is not valid YAML.'),
      '/code/api': [],
    })
    const [shop] = await failed.tree.getChildren()
    const [error] = await failed.tree.getChildren(shop)
    for (const row of [
      children[0],
      volumes,
      volume,
      shop,
      error,
    ])
      expect(tree.getParent(row)).toBeUndefined()
    expect([children[0], error].map(row => row.kind)).toEqual(['failure', 'error'])
  })

  it('finds the repository of an environment when the view groups them', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment(),
      ],
      '/code/api': [],
    })
    const [shop] = await tree.getChildren()
    const [node] = await tree.getChildren(shop)
    expect(tree.getParent(node)).toEqual(shop)
    expect(tree.getParent({
      ...(node as EnvironmentNode),
      repository: repository('gone'),
    })).toBeUndefined()
  })

  it('lets the view reveal the environment of this window, a service and a URL, also when the view groups them', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment(),
      ],
      '/code/api': [],
    }, ['/code/worktrees/feature--login'], {
      'feature/login': info(),
    })
    const view = new FakeTreeView('wt.environments', { treeDataProvider: tree })
    const current = tree.current() as EnvironmentNode
    const [app] = await tree.getChildren(current)
    const [url] = await tree.getChildren(app)
    for (const node of [current, app, url])
      await view.reveal(node, { select: true, focus: true })
    expect(view.revealed.map(({ element }) => element)).toEqual([current, app, url])
    expect(view.errors).toEqual([])
  })

  it('cannot reveal an environment that the view does not show', async () => {
    const { tree, node } = await environmentTree()
    const view = new FakeTreeView('wt.environments', { treeDataProvider: tree })
    await view.reveal({
      ...node,
      environment: environment({ name: 'fix/cart' }),
    })
    expect(view.revealed).toEqual([])
    expect(view.errors).toEqual(['Cannot resolve tree item for element /code/shop/.git::fix/cart'])
  })
})
