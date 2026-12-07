import type { Link } from './linked.js'
import type { RepositoryState } from './store.js'
import type { EnvironmentNode } from './tree.js'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { environment, repository } from '../test/tree.js'
import { fake, resetFake } from '../test/vscode.js'
import { counterpart, linkDescription, linkedCheckout, linkedNode, linkedRepositoryName, linkLines, linkOf, linkSentence, linkTooltip, openLinkedTitle, registerLinkedCommands } from './linked.js'

const shop = repository('shop')
const demo = {
  ...repository('demo'),
  name: 'demo-plugin',
  commonDir: '/code/link-to-demo/.git',
}

/** The host environment of the shop that runs the demo worktree feature/x. */
const host = environment({
  name: 'demo/feature/x',
  branch: 'demo/feature/x',
  path: '/code/worktrees/demo--feature--x',
  nested: {
    repository: '/code/shop/custom/plugins/demo',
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

const hosts: Link = {
  role: 'hosts',
  name: 'feature/x',
  path: '/code/worktrees/demo--feature--x/custom/plugins/demo',
  gitCommonDir: '/code/demo/.git',
  checkout: '/code/shop/custom/plugins/demo',
}

const hostedBy: Link = {
  role: 'hostedBy',
  name: 'demo/feature/x',
  path: '/code/worktrees/demo--feature--x',
  gitCommonDir: '/code/shop/.git',
  checkout: '/code/shop',
}

/** Both repositories, as a workspace with the shop and the demo plugin lists them. */
const both: RepositoryState[] = [
  {
    repository: shop,
    environments: [
      environment(),
      host,
    ],
  },
  {
    repository: demo,
    environments: [nested],
  },
]

describe('links', () => {
  it('reads the other worktree from nested on the host and from host on the nested worktree', () => {
    expect(linkOf(host)).toEqual(hosts)
    expect(linkOf(nested)).toEqual(hostedBy)
    expect(linkOf(environment())).toBeUndefined()
    expect(linkOf(environment({ host: null, nested: null }))).toBeUndefined()
  })

  it('names the other repository as the view does, also when the workspace does not have it', () => {
    expect(linkedRepositoryName(both, hosts)).toBe('demo-plugin')
    expect(linkedRepositoryName([], hosts)).toBe('demo')
    expect(linkedRepositoryName([], { ...hosts, gitCommonDir: '/repos/demo.git' })).toBe('demo')
    expect(linkDescription(both, hosts)).toBe('hosts demo-plugin')
    expect(linkDescription(both, hostedBy)).toBe('in shop')
    expect(linkSentence(both, hosts)).toBe('Hosts the demo-plugin worktree feature/x')
    expect(linkSentence(both, hostedBy)).toBe('Hosted by the shop worktree demo/feature/x')
  })

  it('finds the row of the other worktree by the Git directory with symbolic links resolved', () => {
    expect(linkedNode(both, hosts)).toEqual({ kind: 'environment', repository: demo, environment: nested })
    expect(linkedNode(both, hostedBy)).toEqual({ kind: 'environment', repository: shop, environment: host })
    expect(linkedNode(both, { ...hosts, name: 'feature/y' })).toBeUndefined()
    expect(linkedNode([
      { repository: demo },
    ], hosts)).toBeUndefined()
    expect(linkedNode([], hosts)).toBeUndefined()
    expect(counterpart(both, shop, 'demo/feature/x')).toEqual({ kind: 'environment', repository: demo, environment: nested })
    expect(counterpart(both, demo, 'feature/x')).toEqual({ kind: 'environment', repository: shop, environment: host })
    expect(counterpart(both, shop, 'feature/login')).toBeUndefined()
    expect(counterpart(both, shop, 'fix/cart')).toBeUndefined()
    expect(counterpart([
      { repository: shop },
    ], shop, 'demo/feature/x')).toBeUndefined()
  })

  it('shows the other worktree in a hover with a link that shows it in the view, and its path', () => {
    expect(linkLines(both, hosts)).toEqual([
      {
        label: 'Hosts',
        values: [
          {
            text: 'feature/x',
            command: {
              id: 'wt.showLinked',
              args: [hosts],
            },
            copy: { name: 'Linked worktree name' },
          },
          { text: 'demo-plugin' },
        ],
      },
      {
        label: 'Linked path',
        values: [
          {
            text: '/code/worktrees/demo--feature--x/custom/plugins/demo',
            opens: 'folder',
            copy: { name: 'Linked path' },
          },
        ],
      },
    ])
    expect(linkLines(both, { ...hostedBy, path: null }).map(({ label }) => label)).toEqual(['Hosted by'])
    expect(linkTooltip(both, hostedBy)).toEqual({
      title: 'Hosted by the shop worktree demo/feature/x',
      sections: [
        linkLines(both, hostedBy),
      ],
    })
  })
})

describe('linkedCheckout', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'wt-linked-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('runs wt in the checkout that created the worktree, or else in the main checkout of the repository', async () => {
    const created = join(root, 'shop', 'custom', 'plugins', 'demo')
    const main = join(root, 'demo')
    await mkdir(created, { recursive: true })
    await mkdir(join(main, '.git'), { recursive: true })
    const link = {
      ...hosts,
      checkout: created,
      gitCommonDir: join(main, '.git'),
    }
    expect(linkedCheckout(link)).toBe(created)
    await rm(created, { recursive: true })
    expect(linkedCheckout(link)).toBe(main)
    expect(linkedCheckout({
      ...link,
      gitCommonDir: join(root, 'demo.git'),
    })).toBeUndefined()
    await rm(main, { recursive: true })
    expect(linkedCheckout(link)).toBeUndefined()
  })
})

describe('showLinked', () => {
  let states: RepositoryState[]
  let revealed: EnvironmentNode[]

  beforeEach(() => {
    resetFake()
    states = both
    revealed = []
    registerLinkedCommands({
      store: {
        list: () => states,
      },
      reveal: vi.fn(async (node: EnvironmentNode) => {
        revealed.push(node)
      }),
    })
  })

  async function show(link: Link) {
    await fake.commands.get('wt.showLinked')?.(link)
  }

  it('shows the other worktree in the view', async () => {
    await show(hosts)
    await show(hostedBy)
    expect(revealed).toEqual([
      { kind: 'environment', repository: demo, environment: nested },
      { kind: 'environment', repository: shop, environment: host },
    ])
    expect(fake.messages).toEqual([])
  })

  it('offers to open the other worktree when the workspace does not have its repository', async () => {
    states = [both[0]]
    fake.answer = () => openLinkedTitle
    const here = {
      ...hosts,
      path: tmpdir(),
    }
    await show(here)
    expect(fake.messages).toEqual([
      {
        severity: 'information',
        message: 'demo is not open in this window, so the Worktrees view does not show feature/x.',
        items: ['Open in New Window'],
      },
    ])
    expect(fake.executed).toContainEqual({
      command: 'vscode.openFolder',
      args: [
        { scheme: 'file', fsPath: here.path, path: here.path },
        { forceNewWindow: true },
      ],
    })
  })

  it('says when the view does not list the other worktree, and opens nothing when the message is closed', async () => {
    states = [
      { repository: shop, environments: [] },
      both[1],
    ]
    await show({
      ...hostedBy,
      path: tmpdir(),
    })
    expect(fake.messages.map(({ message, items }) => [message, items])).toEqual([
      [
        'The Worktrees view does not list demo/feature/x of shop.',
        ['Open in New Window'],
      ],
    ])
    expect(fake.executed).toEqual([])
  })

  it('offers nothing to open when the host environment is missing, or the other worktree has no folder', async () => {
    states = [both[1]]
    await show({ ...hostedBy, path: null })
    await show(hostedBy)
    expect(fake.messages).toEqual(Array.from({ length: 2 }, () => ({
      severity: 'information',
      message: 'shop is not open in this window, so the Worktrees view does not show demo/feature/x.',
      items: [],
    })))
  })
})
