import { describe, expect, it } from 'vitest'
import { api, checkout, claimOf, cloning, focus, link, list, ready, settled, shop, startedAt, world } from '../../test/external.js'
import { environment } from '../../test/tree.js'
import { fake, ProgressLocation } from '../../test/vscode.js'
import { internalCommands } from '../commands.js'
import { expiry } from '../external.js'

describe('externalOperations progress', () => {
  it('shows the progress of a run in the focused window, with its step and a link to the environment, and then the result', async () => {
    await list(checkout('creating'))
    await list(checkout('creating', { step: cloning }))
    await list(checkout('creating', { step: cloning }))
    expect(fake.progress).toHaveLength(1)
    const [progress] = fake.progress
    expect(progress.options).toEqual({ location: ProgressLocation.Notification })
    expect(progress.messages).toEqual([
      `Creating feature/checkout, started outside this window. ${link()}`,
      `Creating feature/checkout, started outside this window: ${cloning}. ${link()}`,
    ])
    expect(fake.messages).toEqual([])
    await list(checkout('ready'))
    expect(progress.finished).toBe(true)
    expect(fake.messages).toEqual([ready])
    expect(world.claimed).toEqual(new Set([
      claimOf('progress'),
      claimOf('result'),
    ]))
  })

  it('reveals the environment of the link while it is listed', async () => {
    await list(checkout('creating'))
    await fake.commands.get(internalCommands.showEnvironment)?.(shop.commonDir, 'feature/checkout')
    await fake.commands.get(internalCommands.showEnvironment)?.(shop.commonDir, 'feature/other')
    await fake.commands.get(internalCommands.showEnvironment)?.(api.commonDir, 'feature/checkout')
    expect(world.revealed).toEqual([
      {
        kind: 'environment',
        repository: shop,
        environment: checkout('creating'),
      },
    ])
  })

  it('shows the progress in the first window that gets the focus, once the refresh has the data', async () => {
    await focus(false)
    await list(checkout('creating'))
    expect(fake.progress).toEqual([])
    await focus(true)
    expect(fake.progress).toEqual([])
    await list(checkout('creating', { step: cloning }))
    expect(fake.progress).toHaveLength(1)
  })

  it('leaves the progress and the result to the windows that claimed them', async () => {
    world.claimed.add(claimOf('progress'))
    await list(checkout('creating'))
    expect(fake.progress).toEqual([])
    await list(checkout('ready'))
    expect(fake.messages).toEqual([ready])

    world.claimed = new Set([
      claimOf('result', 'feature/checkout', '2026-12-04T11:00:00.000Z'),
    ])
    fake.messages = []
    await list(checkout('creating', { startedAt: '2026-12-04T11:00:00.000Z' }))
    expect(fake.progress).toHaveLength(1)
    await list(checkout('ready'))
    expect(fake.progress[0].finished).toBe(true)
    expect(fake.messages).toEqual([])
  })

  it('lets a notification expire 30 minutes after the window saw progress or the result', async () => {
    await focus(false)
    await list(checkout('creating'))
    await list(checkout('ready'))
    world.time += expiry + 1
    await focus(true)
    expect(fake.messages).toEqual([])

    world.time = Date.parse(startedAt) + expiry + 1
    await list(checkout('creating', { step: 'Copying configured files' }))
    expect(fake.progress).toEqual([])
    await list(checkout('creating', { step: cloning }))
    expect(fake.progress).toHaveLength(1)
  })

  it('counts a run with an unreadable start time from when the window saw it', async () => {
    world.time += 10 * expiry
    await list(checkout('creating', { startedAt: 'soon' }))
    expect(fake.progress).toHaveLength(1)
  })

  it('cuts a long step short and keeps a link in it from working', async () => {
    const step = `Running hook [docs](https://example.com) ${'a'.repeat(300)}`
    await list(checkout('creating', { step }))
    expect(fake.progress[0].messages).toEqual([
      `Creating feature/checkout, started outside this window: ${step.slice(0, 199).replace('](', '] (')}…. ${link()}`,
    ])
  })

  it('claims the result once a claim of the progress has been made, and says nothing when the environment is gone by then', async () => {
    let open = () => {}
    world.gate = new Promise((resolve) => {
      open = resolve
    })
    await list(checkout('creating'))
    await list(checkout('ready'))
    open()
    await settled()
    expect(fake.progress).toEqual([])
    expect(fake.messages).toEqual([ready])

    fake.messages = []
    const later = '2026-12-04T10:05:00.000Z'
    world.gate = new Promise((resolve) => {
      open = resolve
    })
    await list(checkout('resetting', { startedAt: later }))
    await list(checkout('ready'))
    await list()
    open()
    await settled()
    expect(world.claimed.has(claimOf('result', 'feature/checkout', later))).toBe(true)
    expect(fake.messages).toEqual([])
  })

  it('closes its progress when disposed, and shows nothing for claims that are made afterwards', async () => {
    await list(checkout('creating'))
    let open = () => {}
    world.gate = new Promise((resolve) => {
      open = resolve
    })
    await list(checkout('creating'), environment({ status: 'resetting', step: null, startedAt }))
    world.external.dispose()
    await settled()
    expect(fake.progress[0].finished).toBe(true)
    open()
    await settled()
    expect(fake.progress).toHaveLength(1)
    expect(fake.commands.has(internalCommands.showEnvironment)).toBe(false)
  })
})
