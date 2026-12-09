import { describe, expect, it } from 'vitest'
import { checkout, claimOf, focus, link, list, ready, startedAt, world } from '../../test/external.js'
import { environment, info } from '../../test/tree.js'
import { fake } from '../../test/vscode.js'

describe('externalOperations results', () => {
  it('shows only the result in the first window that gets the focus after the run ended', async () => {
    await focus(false)
    await list(checkout('creating'))
    await list(checkout('ready'))
    expect(fake.messages).toEqual([])
    await focus(true)
    expect(fake.progress).toEqual([])
    expect(fake.messages).toEqual([ready])
    expect(world.claimed).toEqual(new Set([
      claimOf('result'),
    ]))
  })

  it('shows why the setup failed with Reset, Remove and Show Details', async () => {
    world.infos.set('feature/checkout', info({ name: 'feature/checkout', error: 'the worktree.after_create hook exited with code 1.' }))
    await list(checkout('creating'))
    await list(checkout('failed'))
    expect(fake.messages).toEqual([
      {
        severity: 'error',
        message: 'Setting up feature/checkout failed: the worktree.after_create hook exited with code 1.',
        items: ['Reset', 'Remove', 'Show Details'],
      },
    ])
  })

  it('names a failed setup without its reason when wt info fails, and a failed removal', async () => {
    world.infos.set('feature/checkout', new Error('wt info failed'))
    await list(checkout('resetting'))
    await list(checkout('failed'))
    await list(environment({ status: 'removing', step: null, startedAt }))
    await list(environment({ status: 'failed' }))
    expect(fake.messages).toEqual([
      {
        severity: 'error',
        message: 'Setting up feature/checkout failed.',
        items: ['Reset', 'Remove', 'Show Details'],
      },
      {
        severity: 'error',
        message: 'Removing feature/login failed.',
        items: ['Reset', 'Remove', 'Show Details'],
      },
    ])
  })

  it('says that an environment was removed', async () => {
    await list(environment({ status: 'removing', step: null, startedAt }))
    expect(fake.progress[0].messages).toEqual([
      `Removing feature/login, started outside this window. ${link('feature/login')}`,
    ])
    await list()
    expect(fake.messages).toEqual([
      { severity: 'information', message: 'feature/login was removed.', items: [] },
    ])
  })

  it('says nothing about a create whose worktree is gone, a removal that left it ready, or a run that a new one replaced', async () => {
    await list(checkout('creating'))
    await list()
    await list(environment({ status: 'removing', step: null, startedAt }))
    await list(environment({ status: 'ready' }))
    expect(fake.progress.map(({ finished }) => finished)).toEqual([true, true])

    await list(checkout('creating', { startedAt: '2026-12-04T10:01:00.000Z' }))
    await list(checkout('resetting', { startedAt: '2026-12-04T10:02:00.000Z' }))
    expect(fake.progress.map(({ finished }) => finished)).toEqual([true, true, true, false])
    await list(checkout('ready'))
    expect(fake.messages).toEqual([ready])

    // A run that starts before the window got the focus makes the result of the last one stale.
    fake.messages = []
    await focus(false)
    await list(checkout('creating', { startedAt: '2026-12-04T10:03:00.000Z' }))
    await list(checkout('failed'))
    await list(checkout('resetting', { startedAt: '2026-12-04T10:04:00.000Z' }))
    await focus(true)
    expect(fake.messages).toEqual([])
  })
})
