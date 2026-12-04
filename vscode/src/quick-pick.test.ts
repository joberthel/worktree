import type { FakeQuickInput } from '../test/vscode.js'
import type { Environment, EnvironmentInfo } from './cli.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { container, environment, info, treeFor } from '../test/tree.js'
import { fake, QuickPickItemKind, resetFake } from '../test/vscode.js'
import { newWindowButton, quickPickCommand, registerQuickPickCommand, showQuickPick } from './quick-pick.js'

const login = environment()
const cart = environment({
  name: 'fix/cart',
  branch: 'fix/cart',
  path: '/code/worktrees/fix--cart',
  dockerStatus: 'stopped',
  url: null,
})
const failed = environment({
  name: 'review/payment-api',
  branch: 'review/payment-api',
  path: '/code/worktrees/review--payment-api',
  status: 'failed',
  dockerStatus: 'missing',
  url: null,
})
const gone = environment({ name: 'gone', path: null, dockerStatus: 'stopped' })

const here = ['/code/worktrees/feature--login']

/** A quick pick over these environments of the repository shop, and those of blog when given. */
async function setup(shop: Environment[], options: { folders?: string[], blog?: Environment[], details?: EnvironmentInfo | Error } = {}) {
  const results: Record<string, Environment[]> = { '/code/shop': shop }
  if (options.blog !== undefined)
    results['/code/blog'] = options.blog
  const { tree, store } = await treeFor(results, options.folders ?? [], { 'feature/login': options.details ?? info() })
  return { tree, store }
}

/** Opens the quick pick, lets `act` do something in it, and waits until it has closed. */
async function open(context: Awaited<ReturnType<typeof setup>>, act: (input: FakeQuickInput) => void | Promise<void> = input => input.hide()) {
  fake.quickInput = input => void act(input)
  await showQuickPick(context)
  return fake.quickInputs[0]
}

/** The items of a quick pick as text: a separator, or the label and the description. */
function shown(input: FakeQuickInput) {
  return input.items.map(item => item.kind === QuickPickItemKind.Separator
    ? `--- ${item.label}`
    : [item.label, item.description].filter(part => part !== undefined).join(' | '))
}

beforeEach(() => {
  resetFake()
})

describe('the quick pick of the status bar item', () => {
  it('offers the actions of this window\'s environment, the others to switch to, and Create Environment..., as in the mockup', async () => {
    const context = await setup([login, cart, failed, gone], { folders: here })
    let items: string[] = []
    const input = await open(context, async (input) => {
      await vi.waitFor(() => expect(input.items.find(({ label }) => label.endsWith('Show Logs...'))?.description).toBe('app, database'))
      items = shown(input)
      input.hide()
    })
    expect(input.placeholder).toBe('Action or environment')
    expect(input.matchOnDescription).toBe(true)
    expect(items).toEqual([
      '--- this window · running',
      '$(globe) Open https://feature--login.orb.local',
      '$(output) Show Logs... | app, database',
      '$(terminal) Open Shell in Service... | wt docker -- exec',
      '$(debug-restart) Restart',
      '$(debug-stop) Stop',
      '$(history) Reset | recopy files and refresh volumes from the source',
      '$(list-tree) Reveal in Worktrees View',
      '--- switch to',
      '$(circle-outline) fix/cart | stopped',
      '$(error) review/payment-api | failed',
      '--- ',
      '$(add) Create Environment...',
    ])
    expect(input.items.find(({ label }) => label.endsWith('fix/cart'))?.buttons).toEqual([newWindowButton])
    expect(input.disposed).toBe(true)
  })

  it('offers Start for a stopped environment', async () => {
    const context = await setup([
      environment({ dockerStatus: 'stopped', url: null }),
    ], { folders: here })
    const input = await open(context)
    expect(shown(input)).toEqual([
      '--- this window · stopped',
      '$(output) Show Logs...',
      '$(debug-start) Start',
      '$(history) Reset | recopy files and refresh volumes from the source',
      '$(list-tree) Reveal in Worktrees View',
      '--- ',
      '$(add) Create Environment...',
    ])
  })

  it('runs the command of an action for this window\'s environment', async () => {
    const context = await setup([login], { folders: here })
    await open(context, input => input.choose('$(debug-stop) Stop'))
    expect(fake.executed).toEqual([
      {
        command: 'wt.stop',
        args: [
          expect.objectContaining({ kind: 'environment', environment: login }),
        ],
      },
    ])
  })

  it('opens another environment in a new window with its button', async () => {
    const context = await setup([login, cart], { folders: here })
    await open(context, input => input.triggerItem('$(circle-outline) fix/cart'))
    expect(fake.executed).toEqual([
      {
        command: 'wt.openInNewWindow',
        args: [
          expect.objectContaining({ environment: cart }),
        ],
      },
    ])
  })

  it('opens the chosen environment in this window', async () => {
    const context = await setup([login, cart], { folders: here })
    await open(context, input => input.choose('$(circle-outline) fix/cart'))
    expect(fake.executed).toEqual([
      {
        command: 'wt.openInCurrentWindow',
        args: [
          expect.objectContaining({ environment: cart }),
        ],
      },
    ])
  })

  it('creates an environment', async () => {
    const context = await setup([])
    const input = await open(context, input => input.choose('$(add) Create Environment...'))
    expect(shown(input)).toEqual(['$(add) Create Environment...'])
    expect(fake.executed).toEqual([
      { command: 'wt.createEnvironment', args: [] },
    ])
  })

  it('stays open when Enter finds no item', async () => {
    const context = await setup([login], { folders: here })
    const input = await open(context, (input) => {
      input.type('zzz')
      input.accept()
      expect(input.visible).toBe(true)
      input.hide()
    })
    expect(input.disposed).toBe(true)
    expect(fake.executed).toEqual([])
  })

  it('lists the environments of a window without one, by repository', async () => {
    const context = await setup([login], {
      blog: [cart],
    })
    const input = await open(context)
    expect(shown(input)).toEqual([
      '--- switch to · shop',
      '$(circle-filled) feature/login | running · feature--login.orb.local',
      '--- switch to · blog',
      '$(circle-outline) fix/cart | stopped',
      '--- ',
      '$(add) Create Environment...',
    ])
  })

  it('leaves the description of Show Logs... out when wt info fails, finds no service, or answers after the pick closed', async () => {
    for (const details of [
      new Error('wt info failed'),
      info({
        containers: [
          container({ oneOff: true, name: 'app-run-1' }),
        ],
      }),
    ]) {
      resetFake()
      const context = await setup([login], { folders: here, details })
      const input = await open(context, async (input) => {
        await context.store.info(context.tree.environments()[0].repository, 'feature/login')
        input.hide()
      })
      expect(input.items.find(({ label }) => label.endsWith('Show Logs...'))?.description).toBeUndefined()
    }
    resetFake()
    const context = await setup([login], { folders: here })
    const input = await open(context)
    await context.store.info(context.tree.environments()[0].repository, 'feature/login')
    expect(input.items.find(({ label }) => label.endsWith('Show Logs...'))?.description).toBeUndefined()
  })

  it('keeps the active item when the services arrive', async () => {
    const context = await setup([login], { folders: here })
    await open(context, async (input) => {
      input.activeItems = [input.items[3]]
      await vi.waitFor(() => expect(input.items[2].description).toBe('app, database'))
      expect(input.activeItems).toEqual([input.items[3]])
      input.hide()
    })
  })

  it('is a command', async () => {
    const context = await setup([])
    registerQuickPickCommand(context)
    fake.quickInput = input => input.hide()
    await fake.commands.get(quickPickCommand)?.()
    expect(fake.quickInputs).toHaveLength(1)
  })
})
