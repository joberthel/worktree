import type { Environment } from './cli.js'
import type { Repository } from './repositories.js'
import type { Node } from './tree.js'
import { describe, expect, it, vi } from 'vitest'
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

/** The target of a tooltip link that reveals `path`, with the fake `Uri.file` of the tests. */
function folderLink(path: string) {
  return `command:revealFileInOS?${encodeURIComponent(JSON.stringify([
    { scheme: 'file', fsPath: path, path },
  ]))}`
}

/** The copy button a tooltip line ends with. */
function copyButton(value: string, label: string) {
  return ` [$(copy)](command:wt.copyToClipboard?${encodeURIComponent(JSON.stringify([value]))} "Copy ${label}")`
}

/** A tree over a store whose `wt ls` answers from `results`, by repository folder. */
async function treeFor(results: Record<string, Environment[] | Error>, folders: string[] = []) {
  const store = new EnvironmentStore({
    list: async (cwd) => {
      const result = results[cwd]
      if (result instanceof Error)
        throw result
      return result
    },
  })
  store.setRepositories(Object.keys(results).map(cwd => repository(cwd.split('/').at(-1) as string)))
  await store.refresh()
  return {
    store,
    tree: new EnvironmentTree(store, () => folders),
  }
}

describe('environmentTree', () => {
  it('lists the environments at the top when the workspace has one repository', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment(),
        environment({ name: 'fix/cart' }),
      ],
    })
    expect(tree.getChildren().map(node => (node as Extract<Node, { kind: 'environment' }>).environment.name)).toEqual(['feature/login', 'fix/cart'])
  })

  it('groups the environments by repository when the workspace has several', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment(),
      ],
      '/code/api': [],
    })
    const [shop, api] = tree.getChildren()
    expect(tree.getChildren(shop)).toHaveLength(1)
    expect(tree.getChildren(api)).toEqual([])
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
      '/code/shop': new WtError('invalid_config', '.wt.yml is not valid YAML.'),
    })
    const [node] = tree.getChildren()
    expect(tree.getTreeItem(node)).toMatchObject({
      label: '.wt.yml is not valid YAML.',
      id: '/code/shop/.git::error',
      tooltip: '.wt.yml is not valid YAML.',
      contextValue: 'error',
      iconPath: new ThemeIcon('error', new ThemeColor('list.errorForeground')),
    })
  })

  it('describes an environment and recognizes the one this window has open', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment(),
      ],
    }, ['/code/worktrees/feature--login/vendor'])
    const [node] = tree.getChildren()
    const item = tree.getTreeItem(node)
    expect(item).toMatchObject({
      label: 'feature/login',
      id: '/code/shop/.git::feature/login',
      description: 'this window',
      accessibilityInformation: { label: 'feature/login, running, this window' },
      collapsibleState: TreeItemCollapsibleState.None,
      contextValue: 'environment.running',
      iconPath: new ThemeIcon('circle-filled', new ThemeColor('testing.iconPassed')),
    })
    expect(item.tooltip).toBeInstanceOf(MarkdownString)
    expect((item.tooltip as MarkdownString).value).toBe([
      '**feature/login**\n\n',
      `Branch: feature/login${copyButton('feature/login', 'Branch')}  \n`,
      'State: running  \n',
      `Path: [/code/worktrees/feature\\-\\-login](${folderLink('/code/worktrees/feature--login')})${copyButton('/code/worktrees/feature--login', 'Path')}  \n`,
      `Compose project: wt\\-1a2b3c\\-feature\\-\\-login${copyButton('wt-1a2b3c-feature--login', 'Compose project')}  \n`,
      `URL: [https://feature\\-\\-login\\.orb\\.local](https://feature--login.orb.local)${copyButton('https://feature--login.orb.local', 'URL')}  \n`,
    ].join(''))
    expect(item.tooltip).toMatchObject({
      supportThemeIcons: true,
      isTrusted: {
        enabledCommands: ['revealFileInOS', 'wt.copyToClipboard'],
      },
    })
    expect(tree.getChildren(node)).toEqual([])
  })

  it('escapes parentheses that would end a link in the tooltip', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment({ path: '/code/worktrees/login (copy)', url: 'https://login.orb.local/(start)' }),
      ],
    })
    const { value } = tree.getTreeItem(tree.getChildren()[0]).tooltip as MarkdownString
    expect(value).toContain(`](${folderLink('/code/worktrees/login (copy)').replaceAll('(', '%28').replaceAll(')', '%29')})`)
    expect(value).toContain('](https://login.orb.local/%28start%29)')
  })

  it('draws an environment in an unknown state without a theme color', async () => {
    const { tree } = await treeFor({
      '/code/shop': [
        environment({ dockerStatus: 'paused', path: null }),
      ],
    }, ['/code/shop'])
    const item = tree.getTreeItem(tree.getChildren()[0])
    expect(item.iconPath).toEqual(new ThemeIcon('question'))
    expect(item.description).toBe('feature--login.orb.local')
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
