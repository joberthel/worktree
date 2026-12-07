import type { Exec } from '../cli.js'
import type { RepositoryState } from '../store.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { environment, mainCheckout, repository } from '../../test/tree.js'
import { fake, resetFake } from '../../test/vscode.js'
import { internalCommands } from '../commands.js'
import { registerDestructiveCommands } from '../destructive.js'

/*
 * The button "Run docker compose up -d" of an error `no_compose_project`,
 * which starts the Compose project that wt copies volumes from.
 */

const shop = repository('shop')

/** What `git rev-parse --show-toplevel` prints, or the error it fails with. */
let toplevel: string | Error
/** What the store lists, with what `wt info --main` reported. */
let states: RepositoryState[]

function setup() {
  const context = {
    operations: {
      run: vi.fn(async () => ({ status: 'completed', result: undefined }) as const),
      reportError: vi.fn(),
      activity: vi.fn(() => undefined),
    },
    wt: {
      json: vi.fn(),
    },
    exec: vi.fn<Exec>(async () => {
      if (toplevel instanceof Error)
        throw toplevel
      return { stdout: toplevel, stderr: '' }
    }),
    choose: async () => undefined,
    terminals: {
      run: vi.fn(),
    },
    store: {
      list: () => states,
    },
  }
  registerDestructiveCommands(context)
  return context
}

async function startSource(folder: string) {
  await fake.commands.get(internalCommands.startSourceProject)?.(shop, folder)
}

beforeEach(() => {
  resetFake()
  toplevel = '/code/shop\n'
  states = []
})

describe('start the source project', () => {
  it('runs docker compose up -d in a terminal at the top level of the checkout that wt ran in', async () => {
    const { exec, terminals } = setup()
    toplevel = '/code/worktrees/feature--login\n'
    await startSource('/code/worktrees/feature--login/apps/web')
    expect(exec).toHaveBeenCalledWith('git', ['rev-parse', '--show-toplevel'], '/code/worktrees/feature--login/apps/web')
    expect(terminals.run).toHaveBeenCalledWith({
      repository: shop,
      program: 'docker',
      cwd: '/code/worktrees/feature--login',
      args: ['compose', 'up', '-d'],
      name: 'Compose: up -d (feature--login)',
      icon: 'terminal',
      focus: false,
      shell: false,
    })
  })

  it('starts the project of the main checkout as its row does when wt ran there, and not in a worktree', async () => {
    const { operations, terminals } = setup()
    states = [
      {
        repository: shop,
        environments: [
          environment(),
        ],
        main: mainCheckout({ dockerStatus: 'stopped' }),
      },
    ]
    await startSource('/code/shop/apps/web')
    expect(operations.run).toHaveBeenCalledWith({
      repository: shop,
      name: ':main:/code/shop',
      program: 'docker',
      args: [
        'compose',
        '--project-directory',
        '/code/shop',
        '-p',
        'shop',
        '-f',
        '/code/shop/compose.yml',
        'up',
        '-d',
      ],
      cwd: '/code/shop',
      title: 'Starting shop: docker compose up -d',
      activity: 'starting',
    })
    expect(terminals.run).not.toHaveBeenCalled()
    toplevel = '/code/worktrees/feature--login\n'
    await startSource('/code/worktrees/feature--login')
    expect(operations.run).toHaveBeenCalledTimes(1)
    expect(terminals.run).toHaveBeenCalledTimes(1)
  })

  it('runs in the folder itself when Git cannot tell its checkout, or prints nothing', async () => {
    const { terminals } = setup()
    toplevel = new Error('fatal: this operation must be run in a work tree')
    await startSource('/code/shop.git')
    toplevel = ''
    await startSource('/code/shop')
    expect(terminals.run.mock.calls.map(([command]) => (command as { cwd: string }).cwd)).toEqual(['/code/shop.git', '/code/shop'])
  })
})
