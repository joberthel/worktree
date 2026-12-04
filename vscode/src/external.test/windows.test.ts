import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { api, checkout, claimOf, cloning, focus, link, list, ready, settled, setup, shop, startedAt, world } from '../../test/external.js'
import { environment } from '../../test/tree.js'
import { fake } from '../../test/vscode.js'
import { externalTitles } from '../external.js'

describe('externalOperations windows', () => {
  it('lets no other window announce an operation that this window runs itself', async () => {
    // The window of the test makes way for two: one that creates the environment, and one that is focused.
    world.external.dispose()
    world.terminals.dispose()
    const running = new Map([
      ['feature/checkout', 'creating'],
    ])
    setup(running)
    const mine = world.external
    setup(new Map())
    await list(checkout('creating'))
    await list(checkout('creating', { step: cloning }))
    running.clear()
    await list(checkout('ready'))
    expect(fake.progress).toEqual([])
    expect(fake.messages).toEqual([])
    expect(world.claimed).toEqual(new Set([
      claimOf('progress'),
      claimOf('result'),
    ]))
    mine.dispose()
  })

  it('ends the removal of the worktree this window has open once its folder is gone and wt ls fails', async () => {
    const kept = tmpdir()
    world.folders = ['/code/worktrees/feature--login', kept]
    await list(
      environment({ status: 'removing', step: null, startedAt }),
      environment({
        name: 'feature/kept',
        path: kept,
        status: 'removing',
        step: null,
        startedAt,
      }),
      environment({
        name: 'feature/reset',
        path: kept,
        status: 'resetting',
        step: null,
        startedAt,
      }),
      checkout('creating'),
    )
    expect(fake.progress).toHaveLength(4)
    world.states = [
      {
        repository: api,
        error: new Error('wt ls failed'),
      },
      {
        repository: shop,
        error: new Error('spawn wt ENOENT'),
      },
    ]
    world.changed.fire(undefined)
    await settled()
    expect(fake.progress.map(({ finished }) => finished)).toEqual([true, false, false, false])
    expect(fake.messages).toEqual([
      {
        severity: 'warning',
        message: 'feature/login, the worktree of this window, was removed.',
        items: [externalTitles.closeWindow],
      },
    ])
  })

  it('ignores the operations of this window', async () => {
    world.activities.set('feature/checkout', 'creating')
    await list(checkout('creating'))
    await list(checkout('ready'))
    expect(fake.progress).toEqual([])
    expect(fake.messages).toEqual([])

    const later = { startedAt: '2026-12-04T10:05:00.000Z' }
    world.activities.clear()
    await list(checkout('resetting', later))
    world.activities.set('feature/checkout', 'resetting')
    await list(checkout('resetting', later))
    world.activities.clear()
    await list(checkout('ready'))
    expect(fake.progress[0].finished).toBe(true)
    expect(fake.messages).toEqual([])
  })

  it('shows only the result of a run in a terminal of this window, also without the focus', async () => {
    fake.shellIntegration.run('wt create feature/checkout', '/code/shop')
    await focus(false)
    await list(checkout('creating'))
    expect(world.claimed).toEqual(new Set([
      claimOf('progress'),
      claimOf('result'),
    ]))
    await list(checkout('ready'))
    expect(fake.progress).toEqual([])
    expect(fake.messages).toEqual([ready])
  })

  it('knows a terminal run of a bare repository, in the worktree of an environment that is not the one it changes', async () => {
    const bare = { ...shop, commonDir: '/code/shop.git', folders: [] }
    fake.shellIntegration.run('wt create feature/checkout', '/code/worktrees/feature--login')
    world.states = [
      {
        repository: bare,
        environments: [
          environment(),
          checkout('creating', { path: null }),
        ],
      },
    ]
    world.changed.fire(undefined)
    await settled()
    expect(fake.progress).toEqual([])
    expect(world.claimed.size).toBe(2)
  })

  it('tells the window that has the worktree open about a reset or removal, without the focus', async () => {
    world.folders = ['/code/worktrees/feature--login/src']
    await focus(false)
    await list(environment({ status: 'resetting', step: 'Recreating volumes', startedAt }))
    await list(environment({ status: 'ready' }))
    expect(fake.progress[0].messages).toEqual([
      `Resetting feature/login, the worktree of this window, started outside this window: Recreating volumes. ${link('feature/login')}`,
    ])
    expect(fake.messages).toEqual([])
    await focus(true)
    expect(fake.messages).toEqual([
      {
        severity: 'information',
        message: 'feature/login is ready at https://feature--login.orb.local',
        items: ['Open in New Window', 'Open URL'],
      },
    ])

    fake.messages = []
    fake.answer = ({ items }) => items.at(0)
    await focus(false)
    const later = '2026-12-04T10:05:00.000Z'
    await list(environment({ status: 'removing', step: null, startedAt: later }))
    await list()
    expect(fake.messages).toEqual([
      {
        severity: 'warning',
        message: 'feature/login, the worktree of this window, was removed.',
        items: [externalTitles.closeWindow],
      },
    ])
    expect(fake.executed).toContainEqual({ command: 'workbench.action.closeWindow', args: [] })
    expect(world.claimed.has(claimOf('progress', 'feature/login', later))).toBe(true)
  })

  it('shows the removal notice in the window that has the worktree open when its terminal ran wt rm', async () => {
    world.folders = ['/code/worktrees/feature--login']
    fake.shellIntegration.run('wt rm feature/login', '/code/shop')
    await list(environment({ status: 'removing', step: null, startedAt }))
    expect(fake.progress).toEqual([])
    await list()
    expect(fake.messages).toEqual([
      {
        severity: 'warning',
        message: 'feature/login, the worktree of this window, was removed.',
        items: [externalTitles.closeWindow],
      },
    ])
    expect(fake.executed).toEqual([])
  })

  it('forgets the runs of a repository that left the workspace, and keeps them while wt ls fails', async () => {
    world.states = [
      {
        repository: api,
        environments: [
          environment({ name: 'feature/api' }),
        ],
      },
      {
        repository: shop,
        environments: [
          checkout('creating'),
        ],
      },
    ]
    world.changed.fire(undefined)
    await settled()
    expect(fake.progress).toHaveLength(1)
    world.states = [
      {
        repository: shop,
        error: new Error('wt ls failed'),
      },
    ]
    world.changed.fire(undefined)
    await settled()
    expect(fake.progress[0].finished).toBe(false)
    world.states = [
      { repository: api, environments: [] },
    ]
    world.changed.fire(undefined)
    await settled()
    expect(fake.progress[0].finished).toBe(true)
  })
})
