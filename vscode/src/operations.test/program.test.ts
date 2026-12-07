import type { OperationRequest } from '../operations.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setup, shop } from '../../test/runner.js'
import { fake, resetFake } from '../../test/vscode.js'
import { showOutput } from '../operations.js'

beforeEach(() => {
  resetFake()
})

/** Starts the Compose project of the main checkout, as its Start does. */
function startMain(): OperationRequest {
  return {
    repository: shop,
    name: ':main:/code/host',
    program: 'docker',
    args: ['compose', '-p', 'shop', 'up', '-d'],
    cwd: '/code/host',
    title: 'Starting shop: docker compose up -d',
    activity: 'starting',
  }
}

describe('operations of another program than wt', () => {
  it('runs the program with its arguments as they are, shows its progress, and completes when it exits with 0', async () => {
    const { operations, processes, spawnProcess, store, log } = setup()
    const running = operations.run(startMain())
    expect(spawnProcess).toHaveBeenCalledWith('docker', ['compose', '-p', 'shop', 'up', '-d'], '/code/host')
    expect(operations.activity(shop, ':main:/code/host')).toBe('starting')
    expect(operations.activity({ ...shop, commonDir: '/code/host/.git' }, ':main:/code/host')).toBe('starting')
    processes[0].progress(' Container shop-app-1  Started\n')
    processes[0].exit(0)
    await expect(running).resolves.toEqual({ status: 'completed', result: undefined })
    expect(fake.progress[0].messages).toEqual(['Container shop-app-1  Started'])
    expect(log.lines[0]).toBe('info docker compose -p shop up -d (in /code/host)')
    expect(store.refreshEnvironments).toHaveBeenCalledWith('/code/shop/.git', [':main:/code/host'])
    expect(fake.messages).toEqual([])
  })

  it('shows the last line the program printed as its error, or else that it failed', async () => {
    const { operations, processes, log } = setup()
    fake.answer = () => undefined
    const running = operations.run(startMain())
    processes[0].progress('no configuration file provided: not found\n')
    processes[0].exit(1)
    await expect(running).resolves.toEqual({
      status: 'failed',
      error: new Error('no configuration file provided: not found'),
    })
    const silent = operations.run(startMain())
    processes[1].exit(14)
    await expect(silent).resolves.toEqual({
      status: 'failed',
      error: new Error('docker compose -p shop up -d failed.'),
    })
    expect(fake.messages.map(({ message, items }) => [message, items])).toEqual([
      [
        'no configuration file provided: not found',
        [showOutput],
      ],
      [
        'docker compose -p shop up -d failed.',
        [showOutput],
      ],
    ])
    expect(log.lines).toContain('error Starting shop: docker compose up -d failed.')
  })

  it('reports a program that cannot be started as it is, not as a missing wt', async () => {
    const { operations, processes } = setup()
    const running = operations.run(startMain())
    const error = Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' })
    processes[0].emit('error', error)
    await expect(running).resolves.toEqual({ status: 'failed', error })
  })

  it('lets others wait for an operation on the project of a main checkout to end, from any repository that shares it', async () => {
    const { operations, processes } = setup()
    await expect(operations.settled(shop, ':main:/code/host')).resolves.toBe(false)
    const running = operations.run(startMain())
    const settled = operations.settled({ ...shop, commonDir: '/code/host/.git' }, ':main:/code/host')
    const ended = vi.fn()
    void settled.then(ended)
    await Promise.resolve()
    expect(ended).not.toHaveBeenCalled()
    processes[0].exit(0)
    await running
    await expect(settled).resolves.toBe(true)
  })
})
