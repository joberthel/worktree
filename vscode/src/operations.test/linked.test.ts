import type { Repository } from '../repositories.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { completed, setup, shop } from '../../test/runner.js'
import { environment } from '../../test/tree.js'
import { fake, resetFake } from '../../test/vscode.js'

/** The demo plugin, whose Git directory the workspace reaches through a symbolic link. */
const demo: Repository = {
  commonDir: '/code/link-to-demo/.git',
  realCommonDir: '/code/demo/.git',
  name: 'demo',
  cwd: '/code/shop/custom/plugins/demo',
  folders: ['/code/shop/custom/plugins/demo'],
}

/** The host environment of the shop and the demo worktree that it runs, as `wt ls` lists them. */
function linkedPair() {
  const runner = setup()
  runner.store.states = [
    {
      repository: shop,
      environments: [
        environment(),
        environment({
          name: 'demo/feature/x',
          nested: {
            repository: '/code/shop/custom/plugins/demo',
            gitCommonDir: '/code/demo/.git',
            name: 'feature/x',
            path: '/code/worktrees/demo--feature--x/custom/plugins/demo',
          },
        }),
      ],
    },
    {
      repository: demo,
      environments: [
        environment({
          name: 'feature/x',
          host: {
            name: 'demo/feature/x',
            path: '/code/worktrees/demo--feature--x',
            repository: '/code/shop',
            gitCommonDir: '/code/shop/.git',
          },
        }),
      ],
    },
  ]
  return runner
}

beforeEach(() => {
  resetFake()
})

describe('linked worktrees', () => {
  it('shows both worktrees of a linked pair as busy while an operation runs on one of them, and refreshes both afterwards', async () => {
    const { operations, processes, store } = linkedPair()
    const running = operations.run({
      repository: demo,
      name: 'feature/x',
      args: ['rm', 'feature/x', '--force'],
      title: 'Removing feature/x',
      activity: 'removing',
    })
    expect(operations.activity(demo, 'feature/x')).toBe('removing')
    expect(operations.activity(shop, 'demo/feature/x')).toBe('removing')
    expect(operations.activity(shop, 'feature/login')).toBeUndefined()
    expect(operations.activity(shop, 'fix/cart')).toBeUndefined()
    processes[0].exit(0, completed('feature/x'))
    await running
    expect(operations.activity(shop, 'demo/feature/x')).toBeUndefined()
    expect(store.refreshEnvironments.mock.calls).toEqual([
      [
        demo.commonDir,
        ['feature/x'],
      ],
      [
        shop.commonDir,
        ['demo/feature/x'],
      ],
    ])
  })

  it('starts no operation on a worktree while one runs on the worktree linked to it', async () => {
    const { operations, processes } = linkedPair()
    const running = operations.run({
      repository: shop,
      name: 'demo/feature/x',
      args: ['rm', 'feature/x', '--force'],
      title: 'Removing demo/feature/x and the demo worktree feature/x',
      activity: 'removing',
      cwd: '/code/shop/custom/plugins/demo',
    })
    expect(operations.activity(demo, 'feature/x')).toBe('removing')
    await expect(operations.run({
      repository: demo,
      name: 'feature/x',
      args: ['reset', 'feature/x', '--force'],
      title: 'Resetting feature/x',
      activity: 'resetting',
    })).resolves.toEqual({ status: 'busy' })
    expect(fake.messages.map(({ message }) => message)).toEqual(['Removing demo/feature/x and the demo worktree feature/x is still in progress.'])
    expect(processes).toHaveLength(1)
    processes[0].exit(0, completed('feature/x'))
    await running
  })
})
