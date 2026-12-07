import type { MarkdownString } from '../../test/vscode.js'
import type { EnvironmentNode, LinkNode } from '../tree.js'
import { describe, expect, it } from 'vitest'
import { copyButton, folderLink } from '../../test/tooltips.js'
import { environment, info, markdown, treeFor } from '../../test/tree.js'
import { ThemeColor, ThemeIcon, TreeItem, TreeItemCollapsibleState } from '../../test/vscode.js'
import { WtError } from '../cli.js'
import { commandTarget } from '../markdown.js'

/** The host environment of the shop that runs the demo worktree feature/x. */
const host = environment({
  name: 'demo/feature/x',
  branch: 'demo/feature/x',
  path: '/code/worktrees/demo--feature--x',
  nested: {
    repository: '/code/demo',
    gitCommonDir: '/code/demo/.git',
    name: 'feature/x',
    path: '/code/worktrees/demo--feature--x/custom/plugins/demo',
  },
})

/** The worktree feature/x of the demo plugin, which runs in its host environment. */
const nested = environment({
  name: 'feature/x',
  branch: 'feature/x',
  path: '/code/worktrees/demo--feature--x/custom/plugins/demo',
  host: {
    name: 'demo/feature/x',
    path: '/code/worktrees/demo--feature--x',
    repository: '/code/shop',
    gitCommonDir: '/code/shop/.git',
  },
})

const hostLink = {
  role: 'hosts',
  name: 'feature/x',
  path: '/code/worktrees/demo--feature--x/custom/plugins/demo',
  gitCommonDir: '/code/demo/.git',
  checkout: '/code/demo',
}

/** A workspace with the shop and the demo plugin, and what `wt info` reports for both worktrees. */
async function pair(hostOverrides = {}, infos = {}) {
  const setup = await treeFor({
    '/code/shop': [
      {
        ...host,
        ...hostOverrides,
      },
    ],
    '/code/demo': [
      nested,
    ],
  }, [], {
    'demo/feature/x': info({ name: 'demo/feature/x' }),
    'feature/x': info({ name: 'feature/x', containers: [], volumes: {} }),
    ...infos,
  })
  const [shopRow, demoRow] = await setup.tree.getChildren()
  const [hostNode] = await setup.tree.getChildren(shopRow) as EnvironmentNode[]
  const [nestedNode] = await setup.tree.getChildren(demoRow) as EnvironmentNode[]
  return { ...setup, hostNode, nestedNode }
}

describe('linked worktrees', () => {
  it('names the other repository in the description of both rows', async () => {
    const { tree, hostNode, nestedNode } = await pair()
    expect(tree.getTreeItem(hostNode)).toMatchObject({
      description: 'hosts demo',
      accessibilityInformation: { label: 'demo/feature/x, running, hosts demo' },
      collapsibleState: TreeItemCollapsibleState.Collapsed,
    })
    expect(tree.getTreeItem(nestedNode)).toMatchObject({
      description: 'in shop',
      accessibilityInformation: { label: 'feature/x, running, in shop' },
    })
    expect(tree.describe(hostNode).presentation.description).toBe('hosts demo')
  })

  it('names a repository that the workspace does not have after its main checkout', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        {
          ...host,
          nested: { ...host.nested!, gitCommonDir: '/code/plugins/demo/.git' },
        },
      ],
    })
    const [node] = await tree.getChildren()
    expect(tree.getTreeItem(node).description).toBe('hosts demo')
  })

  it('leads from each worktree to the other with its first row', async () => {
    const { tree, hostNode, nestedNode } = await pair()
    const hostChildren = await tree.getChildren(hostNode)
    expect(hostChildren.map(({ kind }) => kind)).toEqual([
      'link',
      'service',
      'service',
      'volumes',
    ])
    const link = hostChildren[0] as LinkNode
    expect(link).toEqual({
      kind: 'link',
      id: '/code/shop/.git::demo/feature/x::link',
      environment: hostNode,
      link: hostLink,
    })
    const item = tree.getTreeItem(link)
    expect(item).toMatchObject({
      label: 'demo',
      id: '/code/shop/.git::demo/feature/x::link',
      collapsibleState: TreeItemCollapsibleState.None,
      accessibilityInformation: { label: 'Hosts the demo worktree feature/x' },
      contextValue: 'link',
      command: {
        command: 'wt.showLinked',
        title: 'Show in Worktrees View',
        arguments: [hostLink],
      },
    })
    expect(item.description).toBeUndefined()
    expect(item.iconPath).toEqual(new ThemeIcon('link', new ThemeColor('charts.blue')))
    const target = commandTarget('wt.showLinked', [hostLink])
    expect(markdown(item)).toBe([
      '**Hosts&nbsp;the&nbsp;demo&nbsp;worktree&nbsp;feature/x**\n\n',
      `Hosts:&nbsp;[feature/x](${target})${copyButton('feature/x', 'Linked worktree name')}&nbsp;·&nbsp;demo  \n`,
      `Linked&nbsp;path:&nbsp;[/code/worktrees/demo--feature--x/custom/plugins/demo](${folderLink('/code/worktrees/demo--feature--x/custom/plugins/demo')})${copyButton('/code/worktrees/demo--feature--x/custom/plugins/demo', 'Linked path')}  \n`,
    ].join(''))
    expect((item.tooltip as MarkdownString).isTrusted).toEqual({
      enabledCommands: ['revealFileInOS', 'wt.copyToClipboard', 'wt.showLinked'],
    })
    expect(await tree.getChildren(link)).toEqual([])
    expect(tree.getParent(link)).toBeUndefined()
    const [back] = await tree.getChildren(nestedNode)
    expect(tree.getTreeItem(back)).toMatchObject({
      label: 'shop',
      accessibilityInformation: { label: 'Hosted by the shop worktree demo/feature/x' },
    })
  })

  it('shows the other worktree in the hover of both rows', async () => {
    const { tree, hostNode, nestedNode } = await pair()
    const hostItem = await tree.resolveTreeItem(new TreeItem('demo/feature/x') as never, hostNode)
    const lines = markdown(hostItem).split('\n')
    expect(lines.find(line => line.startsWith('Hosts:'))).toBe(`Hosts:&nbsp;[feature/x](${commandTarget('wt.showLinked', [hostLink])})${copyButton('feature/x', 'Linked worktree name')}&nbsp;·&nbsp;demo  `)
    expect(lines.findIndex(line => line.startsWith('Path:'))).toBeLessThan(lines.findIndex(line => line.startsWith('Hosts:')))
    expect(lines.some(line => line.startsWith('Linked&nbsp;path:'))).toBe(true)
    const nestedItem = await tree.resolveTreeItem(new TreeItem('feature/x') as never, nestedNode)
    expect(markdown(nestedItem)).toContain('Hosted&nbsp;by:&nbsp;[demo/feature/x]')
    expect(tree.tooltip(nestedNode).sections[0].map(({ label }) => label)).toContain('Hosted by')
  })

  it('leads to the other worktree also while it is being set up, or when wt info failed', async () => {
    const busy = await pair({ status: 'creating', dockerStatus: 'missing' })
    expect(busy.tree.getTreeItem(busy.hostNode).collapsibleState).toBe(TreeItemCollapsibleState.Collapsed)
    expect((await busy.tree.getChildren(busy.hostNode)).map(({ kind }) => kind)).toEqual(['link'])
    expect(busy.details).not.toHaveBeenCalledWith('demo/feature/x', expect.anything())
    const failed = await pair({}, {
      'demo/feature/x': new WtError('error', 'docker ps failed'),
    })
    expect((await failed.tree.getChildren(failed.hostNode)).map(({ kind }) => kind)).toEqual(['link', 'error'])
  })
})
