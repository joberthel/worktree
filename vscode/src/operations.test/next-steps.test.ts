import type { OperationRequest } from '../operations.js'
import type { EnvironmentNode } from '../tree.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { completed, failure, setup, shop, stop } from '../../test/runner.js'
import { fake, resetFake } from '../../test/vscode.js'
import { WtError } from '../cli.js'
import { nextStepTitles, showOutput } from '../operations.js'

beforeEach(() => {
  resetFake()
})

describe('next steps of an error', () => {
  const node: EnvironmentNode = {
    kind: 'environment',
    repository: shop,
    environment: {
      name: 'feature/login',
      branch: 'feature/login',
      path: '/code/worktrees/feature--login',
      status: 'ready',
      dockerStatus: 'running',
      projectName: 'wt-1a2b3c-feature--login',
      url: null,
    },
  }

  /** Fails an operation on `node` with `code`, clicks `button`, and resolves with the buttons the error offered. */
  async function fail(code: string, button?: string, request: Partial<OperationRequest> = { node }) {
    const { operations, processes, log } = setup()
    fake.answer = () => button
    const running = operations.run({
      ...stop(),
      ...request,
    })
    processes[0].exit(1, failure(code, `It failed with ${code}.`))
    await running
    await vi.waitFor(() => expect(fake.messages).toHaveLength(1))
    return { items: fake.messages[0].items, log }
  }

  beforeEach(() => {
    for (const command of [
      'wt.unlock',
      'wt.reset',
      'wt.remove',
      'wt.startSourceProject',
      'wt.showDetails',
    ])
      fake.commands.set(command, () => {})
  })

  it('offers Unlock and Show Output for a lock, and Unlock acts on the environment with the error', async () => {
    const { items } = await fail('locked', nextStepTitles.unlock)
    expect(items).toEqual(['Unlock', showOutput])
    await vi.waitFor(() => expect(fake.executed).toEqual([
      {
        command: 'wt.unlock',
        args: [
          node,
          new WtError('locked', 'It failed with locked.'),
        ],
      },
    ]))
  })

  it('offers to start the Compose project of the checkout that wt ran in, and Show Output, also without an environment', async () => {
    const { items } = await fail('no_compose_project', nextStepTitles.startSource, {})
    expect(items).toEqual(['Run docker compose up -d', showOutput])
    await vi.waitFor(() => expect(fake.executed).toEqual([
      {
        command: 'wt.startSourceProject',
        args: [shop, '/code/shop'],
      },
    ]))
    resetFake()
    fake.commands.set('wt.startSourceProject', () => {})
    await fail('no_compose_project', nextStepTitles.startSource, { node, cwd: '/code/worktrees/feature--login' })
    await vi.waitFor(() => expect(fake.executed).toEqual([
      {
        command: 'wt.startSourceProject',
        args: [shop, '/code/worktrees/feature--login'],
      },
    ]))
  })

  it('takes the repository of the environment for an error of another command, and offers nothing to start without either', async () => {
    const { operations } = setup()
    operations.reportError('Show Details of feature/login', new WtError('no_compose_project', 'No Compose project found.'), { node })
    operations.reportError('Create feature/login', new WtError('no_compose_project', 'No Compose project found.'))
    expect(fake.messages.map(({ items }) => items)).toEqual([
      ['Run docker compose up -d', showOutput],
      [showOutput],
    ])
  })

  it('offers Reset and Remove for an environment that is not ready', async () => {
    const { items } = await fail('not_ready', nextStepTitles.remove)
    expect(items).toEqual(['Reset', 'Remove'])
    await vi.waitFor(() => expect(fake.executed).toEqual([
      {
        command: 'wt.remove',
        args: [node],
      },
    ]))
  })

  it('offers Reset, Remove and Show Details for a failed setup, and Show Details opens the details of the environment', async () => {
    const { items } = await fail('setup_failed', nextStepTitles.showDetails)
    expect(items).toEqual(['Reset', 'Remove', 'Show Details'])
    await vi.waitFor(() => expect(fake.executed).toEqual([
      {
        command: 'wt.showDetails',
        args: [node],
      },
    ]))
  })

  it('offers Retry for a change while wt waited, and runs the command again', async () => {
    const retry = vi.fn()
    const { items } = await fail('changed', nextStepTitles.retry, { node, retry })
    expect(items).toEqual(['Retry'])
    await vi.waitFor(() => expect(retry).toHaveBeenCalledTimes(1))
  })

  it('offers Show Output for other errors, and when it does not know the environment or how to retry', async () => {
    expect((await fail('command_failed')).items).toEqual([showOutput])
    resetFake()
    expect((await fail('locked', undefined, {})).items).toEqual([showOutput])
    resetFake()
    expect((await fail('not_ready', undefined, {})).items).toEqual([showOutput])
    resetFake()
    const { items, log } = await fail('changed', showOutput)
    expect(items).toEqual([showOutput])
    await vi.waitFor(() => expect(log.shown).toBe(1))
  })

  it('finds the environment that an operation creates once it has been refreshed, and offers Show Output with every next step when asked', async () => {
    const { operations, processes, store } = setup()
    let refreshed = false
    store.refreshEnvironments.mockImplementation(async () => {
      expect(fake.messages).toEqual([])
      refreshed = true
    })
    const find = vi.fn(() => refreshed
      ? node
      : undefined)
    fake.answer = () => nextStepTitles.reset
    const running = operations.run({
      ...stop(),
      node: undefined,
      find,
      showOutput: true,
    })
    processes[0].exit(1, failure('setup_failed', 'The hook failed.'))
    await running
    expect(fake.messages.map(({ items }) => items)).toEqual([
      [
        'Reset',
        'Remove',
        'Show Details',
        showOutput,
      ],
    ])
    await vi.waitFor(() => expect(fake.executed).toEqual([
      {
        command: 'wt.reset',
        args: [node],
      },
    ]))
    resetFake()
    expect((await fail('locked', undefined, { node, showOutput: true })).items).toEqual(['Unlock', showOutput])
    resetFake()
    expect((await fail('setup_failed', undefined, {
      find: () => undefined,
      showOutput: true,
    })).items).toEqual([showOutput])
  })

  it('offers them for errors of other commands too', async () => {
    const { operations } = setup()
    operations.reportError('Show Details of feature/login', new WtError('not_ready', 'feature/login is not ready.'), { node })
    expect(fake.messages[0].items).toEqual(['Reset', 'Remove'])
  })

  it('runs wt in another folder when the request names one', async () => {
    const { operations, spawnProcess, processes, log } = setup()
    const running = operations.run({
      ...stop(),
      cwd: '/code/shop-main',
    })
    expect(spawnProcess.mock.calls[0][2]).toBe('/code/shop-main')
    expect(log.lines[0]).toBe('info /usr/local/bin/wt stop feature/login --format json (in /code/shop-main)')
    processes[0].exit(0, completed())
    await running
  })
})
