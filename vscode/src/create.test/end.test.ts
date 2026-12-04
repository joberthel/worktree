import type { EnvironmentNode } from '../tree.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { choose, create, enter, environment, resetWorld, script, setup, shop, world } from '../../test/create.js'
import { fake } from '../../test/vscode.js'
import { itemCommands } from '../commands.js'
import { readyTitles } from '../create.js'
import { nextStepTitles } from '../operations.js'

beforeEach(() => {
  resetWorld()
})

describe('the end of create environment', () => {
  /** Runs Create Environment for `feature/checkout` from HEAD. */
  async function createCheckout() {
    world.states = [
      { repository: shop, environments: [] },
    ]
    script(enter('feature/checkout'), choose('New branch from HEAD'))
    await create()
  }

  const checkout: EnvironmentNode = {
    kind: 'environment',
    repository: shop,
    environment: environment('feature/checkout', { status: 'failed', dockerStatus: 'missing' }),
  }

  it('says that an environment without a URL is ready and opens it in a new window', async () => {
    const { context } = setup()
    world.after = [
      {
        repository: shop,
        environments: [
          environment('feature/checkout'),
        ],
      },
    ]
    fake.answer = () => readyTitles.openInNewWindow
    await createCheckout()
    const node = {
      kind: 'environment',
      repository: shop,
      environment: environment('feature/checkout'),
    }
    expect(context.reveal).toHaveBeenCalledWith(node)
    expect(fake.messages).toEqual([
      {
        severity: 'information',
        message: 'feature/checkout is ready.',
        items: [readyTitles.openInNewWindow],
      },
    ])
    expect(fake.executed).toEqual([
      {
        command: itemCommands.openInNewWindow,
        args: [node],
      },
    ])
  })

  it('says that the environment is ready even when its row cannot be revealed', async () => {
    const { context } = setup()
    context.reveal = async () => Promise.reject(new Error('Cannot resolve tree item'))
    world.after = [
      {
        repository: shop,
        environments: [
          environment('feature/checkout'),
        ],
      },
    ]
    await createCheckout()
    expect(fake.messages.map(({ message }) => message)).toEqual(['feature/checkout is ready.'])
  })

  it('opens nothing when the notification is closed, and only says that the environment is ready when the view does not list it', async () => {
    const { context } = setup()
    world.after = [
      {
        repository: shop,
        environments: [
          environment('feature/checkout'),
        ],
      },
    ]
    await createCheckout()
    expect(fake.executed).toEqual([])
    world.after = [
      { repository: shop },
    ]
    fake.messages.length = 0
    await createCheckout()
    expect(context.reveal).toHaveBeenCalledTimes(1)
    expect(fake.messages).toEqual([
      { severity: 'information', message: 'feature/checkout is ready.', items: [] },
    ])
  })

  it('offers Reset and Remove for what a cancelled create left', async () => {
    setup()
    world.outcome = { status: 'cancelled' }
    world.after = [
      {
        repository: shop,
        environments: [checkout.environment],
      },
    ]
    fake.answer = () => nextStepTitles.reset
    await createCheckout()
    expect(fake.messages).toEqual([
      {
        severity: 'warning',
        message: 'Creating feature/checkout was cancelled. Its worktree is left with an unfinished setup.',
        items: [nextStepTitles.reset, nextStepTitles.remove],
      },
    ])
    fake.answer = () => nextStepTitles.remove
    await createCheckout()
    fake.answer = () => undefined
    await createCheckout()
    expect(fake.executed).toEqual([
      {
        command: itemCommands.reset,
        args: [checkout],
      },
      {
        command: itemCommands.remove,
        args: [checkout],
      },
    ])
  })

  it('says when a cancelled create left nothing, and leaves a failure to the operation runner', async () => {
    const { context } = setup()
    world.outcome = { status: 'cancelled' }
    await createCheckout()
    expect(fake.messages).toEqual([
      { severity: 'information', message: 'Creating feature/checkout was cancelled before its worktree was created.', items: [] },
    ])
    fake.messages.length = 0
    world.outcome = {
      status: 'failed',
      error: new Error('setup failed'),
    }
    await createCheckout()
    world.outcome = { status: 'busy' }
    await createCheckout()
    expect(fake.messages).toEqual([])
    expect(context.reveal).not.toHaveBeenCalled()
  })
})
