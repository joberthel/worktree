import type { Environment } from '../cli.js'
import type { RepositoryState } from '../store.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { settled, setup, shop, startedAt, world } from '../../test/external.js'
import { completed } from '../../test/runner.js'
import { environment, repository } from '../../test/tree.js'
import { fake } from '../../test/vscode.js'
import { externalTitles } from '../external.js'

/*
 * wt creates, resets and removes a worktree of a nested repository together
 * with its host environment, so the windows announce only one of both runs.
 */

/** The demo plugin, whose Git directory the workspace reaches through a symbolic link. */
const demo = {
  ...repository('demo'),
  commonDir: '/code/link-to-demo/.git',
}

/** The checkout of the demo plugin that created its worktree, which exists, so that a window can run `wt ls` there. */
const checkout = tmpdir()

/** The start of the run of the host environment, which wt saves later than the one of the nested worktree. */
const hostStartedAt = '2026-12-04T10:00:05.000Z'

/** How a claim of the pair is named: after the run of the nested worktree, in its Git directory with symbolic links resolved. */
function claimOf(kind: 'progress' | 'result') {
  return JSON.stringify([
    kind,
    demo.realCommonDir,
    'feature/x',
    startedAt,
  ])
}

/** How a claim of the run of a host environment alone is named. */
function hostClaimOf(kind: 'progress' | 'result', name = 'demo/feature/x') {
  return JSON.stringify([
    kind,
    shop.realCommonDir,
    name,
    hostStartedAt,
  ])
}

/** The host environment of the shop that runs the demo worktree feature/x. */
function host(status: string | null, nestedRepository = checkout): Environment {
  return environment({
    name: 'demo/feature/x',
    branch: 'demo/feature/x',
    path: '/code/worktrees/demo--feature--x',
    url: null,
    status,
    step: null,
    startedAt: status === 'ready'
      ? null
      : hostStartedAt,
    nested: {
      repository: nestedRepository,
      gitCommonDir: demo.realCommonDir,
      name: 'feature/x',
      path: '/code/worktrees/demo--feature--x/custom/plugins/demo',
    },
  })
}

/** The worktree feature/x of the demo plugin. */
function nested(status: string | null): Environment {
  return environment({
    name: 'feature/x',
    branch: 'feature/x',
    path: '/code/worktrees/demo--feature--x/custom/plugins/demo',
    url: null,
    status,
    step: null,
    startedAt: status === 'ready'
      ? null
      : startedAt,
    host: {
      name: 'demo/feature/x',
      path: '/code/worktrees/demo--feature--x',
      repository: '/code/shop',
      gitCommonDir: shop.realCommonDir,
    },
  })
}

/** Lists the shop with the host environment and the demo plugin with its worktree, and what `wt ls` lists in the demo plugin. */
async function list(hostStatus: string | null, nestedStatus: string | null) {
  world.states = [
    {
      repository: shop,
      environments: [
        host(hostStatus),
      ],
    },
    {
      repository: demo,
      environments: [
        nested(nestedStatus),
      ],
    },
  ]
  world.listed.set(checkout, [
    nested(nestedStatus),
  ])
  world.changed.fire(undefined)
  await settled()
}

const followsShop = ({ repository }: RepositoryState) => repository === shop
const followsDemo = ({ repository }: RepositoryState) => repository === demo

/** Opens the window of the test anew, following only the repositories that `follows` takes. */
function reopen(follows: (state: RepositoryState) => boolean) {
  world.external.dispose()
  world.terminals.dispose()
  setup(world.activities, follows)
}

describe('externalOperations of linked worktrees', () => {
  it('announces only the run of the nested worktree in a window that follows both repositories', async () => {
    await list('creating', 'creating')
    expect(fake.progress).toHaveLength(1)
    expect(fake.progress[0].messages[0]).toMatch(/^Creating feature\/x, started outside this window\./)
    await list('ready', 'ready')
    expect(fake.messages.map(({ message }) => message)).toEqual(['feature/x is ready.'])
    expect(world.claimed).toEqual(new Set([
      claimOf('progress'),
      claimOf('result'),
    ]))
    expect(world.listedIn).toEqual([])
  })

  it('leaves the host run to the window that follows only the nested repository and announced the pair', async () => {
    reopen(followsDemo)
    const plugin = { external: world.external, terminals: world.terminals }
    setup(world.activities, followsShop)
    await list('removing', 'removing')
    expect(fake.progress).toHaveLength(1)
    expect(fake.progress[0].messages[0]).toMatch(/^Removing feature\/x, started outside this window\./)
    expect(world.listedIn).toEqual([checkout])
    world.states = [
      { repository: shop, environments: [] },
      { repository: demo, environments: [] },
    ]
    world.changed.fire(undefined)
    await settled()
    expect(fake.progress).toHaveLength(1)
    expect(fake.messages.map(({ message }) => message)).toEqual(['feature/x was removed.'])
    expect(world.claimed).toEqual(new Set([
      claimOf('progress'),
      claimOf('result'),
    ]))
    plugin.external.dispose()
    plugin.terminals.dispose()
  })

  it('announces the host run in a window that follows only the host repository, under the name of the nested run', async () => {
    reopen(followsShop)
    await list('resetting', 'resetting')
    expect(fake.progress).toHaveLength(1)
    expect(fake.progress[0].messages[0]).toMatch(/^Resetting demo\/feature\/x, started outside this window\./)
    expect(world.claimed).toEqual(new Set([
      claimOf('progress'),
    ]))
  })

  it('names the claims after the host run when the nested repository shows no run or wt ls cannot list it', async () => {
    reopen(followsShop)
    world.listed.set(checkout, [
      nested('ready'),
    ])
    world.states = [
      {
        repository: shop,
        environments: [
          host('resetting'),
          {
            ...host('removing', join(checkout, 'gone')),
            name: 'demo/feature/y',
          },
          {
            ...host('creating', '/code/plugins/other'),
            name: 'other/feature/x',
            nested: {
              ...host(null).nested!,
              repository: '/',
              gitCommonDir: '/code/other/.git',
            },
          },
        ],
      },
    ]
    world.changed.fire(undefined)
    await settled()
    expect(world.claimed).toEqual(new Set([
      hostClaimOf('progress'),
      hostClaimOf('progress', 'demo/feature/y'),
      hostClaimOf('progress', 'other/feature/x'),
    ]))
    expect(world.listedIn).toEqual([checkout, '/'])
  })

  it('announces nothing that this window runs itself on either worktree, and claims the pair', async () => {
    const running = world.operations.run({
      repository: demo,
      name: 'feature/x',
      args: ['reset', 'feature/x', '--force'],
      title: 'Resetting feature/x',
      activity: 'resetting',
    })
    await list('resetting', 'resetting')
    expect(fake.progress.map(({ options }) => options.title)).toEqual(['Resetting feature/x'])
    expect(world.claimed).toEqual(new Set([
      claimOf('progress'),
      claimOf('result'),
    ]))
    world.processes[0].exit(0, completed('feature/x'))
    await running
    await list('ready', 'ready')
    expect(fake.messages).toEqual([])
  })

  it('tells a window that has the host worktree open that its worktree was removed', async () => {
    world.folders = ['/code/worktrees/demo--feature--x']
    await list('removing', 'removing')
    expect(fake.progress[0].messages[0]).toMatch(/^Removing feature\/x and demo\/feature\/x, the worktree of this window, started outside this window\./)
    world.states = [
      { repository: shop, environments: [] },
      { repository: demo, environments: [] },
    ]
    world.changed.fire(undefined)
    await settled()
    expect(fake.messages).toEqual([
      {
        severity: 'warning',
        message: 'demo/feature/x, the worktree of this window, was removed.',
        items: [externalTitles.closeWindow],
      },
    ])
  })
})
