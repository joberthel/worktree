import type { MainCheckout } from '../cli.js'
import type { RepositoryState } from '../store.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { choose, create, enter, environment, resetWorld, script, setup, shop, world } from '../../test/create.js'
import { mainCheckout } from '../../test/tree.js'
import { fake } from '../../test/vscode.js'
import { startAndCreateTitle } from '../create.js'

beforeEach(() => {
  resetWorld()
})

/** The shop with its environment and what `wt info --main` reports about its main checkout. */
function shopWith(main: RepositoryState['main'], environments = [
  environment('feature/login'),
]): RepositoryState[] {
  return [
    { repository: shop, environments, main },
  ]
}

/** Runs Create Environment for `feature/checkout` from HEAD, once the store says this about the main checkout. */
async function createCheckout(main: RepositoryState['main'], environments?: ReturnType<typeof environment>[]) {
  world.refreshed = shopWith(main, environments)
  script(enter('feature/checkout'), choose('New branch from HEAD'))
  await create()
}

const stopped: MainCheckout = mainCheckout({ dockerStatus: 'stopped' })

describe('create environment while the main Compose project is not running', () => {
  it('asks to start it first, starts it with the progress that names the environment, and then creates it', async () => {
    const { context, run } = setup()
    fake.answer = ({ options }) => options?.modal === true
      ? startAndCreateTitle
      : undefined
    await createCheckout(stopped)
    expect(context.store.refreshEnvironments).toHaveBeenCalledWith('/code/shop/.git', [])
    expect(fake.messages[0]).toEqual({
      severity: 'warning',
      message: 'The main Compose project of shop is not running',
      items: [startAndCreateTitle],
      options: {
        modal: true,
        detail: 'wt create copies the volumes of the main checkout. Start its project in /code/shop first?',
      },
    })
    expect(run.mock.calls.map(([request]) => request)).toEqual([
      {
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
        title: 'Starting shop: docker compose up -d. Then creating feature/checkout.',
        activity: 'starting',
      },
      expect.objectContaining({
        args: ['create', 'feature/checkout'],
        title: 'Creating feature/checkout',
      }),
    ])
  })

  it('creates the project when there is none yet', async () => {
    const { run } = setup()
    fake.answer = () => startAndCreateTitle
    await createCheckout(mainCheckout({
      projectName: null,
      configFiles: [],
      dockerStatus: 'missing',
      containers: [],
    }))
    expect(fake.messages[0].message).toBe('The main Compose project of shop is not running')
    expect(run.mock.calls[0][0].args).toEqual(['compose', 'up', '-d'])
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('names the project directory of a nested repository, where the project runs', async () => {
    setup()
    await createCheckout(mainCheckout({ dockerStatus: 'finished', projectDirectory: '/code/host' }))
    expect(fake.messages[0].options?.detail).toBe('wt create copies the volumes of the main checkout. Start its project in /code/host first?')
  })

  it('asks too when wt ls failed, so no worktree is known to have the folder', async () => {
    setup()
    world.refreshed = [
      {
        repository: shop,
        error: new Error('.wt.yml is not valid YAML.'),
        main: stopped,
      },
    ]
    script(enter('feature/checkout'), choose('New branch from HEAD'))
    await create()
    expect(fake.messages[0].message).toBe('The main Compose project of shop is not running')
  })

  it('waits for an operation that this window runs on the project, such as Start, and looks again', async () => {
    const { context, run } = setup()
    context.operations.settled = vi.fn(async () => {
      world.refreshed = shopWith(mainCheckout())
      return true
    })
    await createCheckout(stopped)
    expect(context.operations.settled).toHaveBeenCalledWith(shop, ':main:/code/shop')
    expect(context.store.refreshEnvironments).toHaveBeenCalledTimes(2)
    expect(fake.messages.filter(({ options }) => options?.modal === true)).toEqual([])
    expect(run.mock.calls.map(([request]) => request.args)).toEqual([
      ['create', 'feature/checkout'],
    ])
  })

  it('creates nothing when the dialog is cancelled', async () => {
    const { run } = setup()
    await createCheckout(stopped)
    expect(fake.messages).toHaveLength(1)
    expect(run).not.toHaveBeenCalled()
  })

  it('creates nothing when the project did not start', async () => {
    const { run } = setup()
    fake.answer = () => startAndCreateTitle
    world.outcome = {
      status: 'failed',
      error: new Error('no configuration file provided: not found'),
    }
    await createCheckout(stopped)
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('create environment without asking about the main Compose project', () => {
  it.each([
    [
      'it runs',
      mainCheckout(),
    ],
    [
      'some of its containers exited',
      mainCheckout({ dockerStatus: 'running (1 exited)' }),
    ],
    [
      'wt info --main failed',
      new Error('Cannot connect to the Docker daemon.'),
    ],
    [
      'wt found several projects, which Start cannot fix',
      mainCheckout({ projectName: null, dockerStatus: 'unknown', error: 'Multiple Compose projects have containers in /code/shop: shop, shop-old.' }),
    ],
    ['wt info --main has not answered', undefined],
  ])('when %s', async (_case, main) => {
    const { run } = setup()
    await createCheckout(main)
    expect(fake.messages.filter(({ options }) => options?.modal === true)).toEqual([])
    expect(run.mock.calls.map(([request]) => request.args)).toEqual([
      ['create', 'feature/checkout'],
    ])
  })

  it('when wt runs in a worktree, whose project it copies instead', async () => {
    const { run } = setup()
    await createCheckout(stopped, [
      environment('feature/login', { path: '/code/shop' }),
      environment('fix/cart', { path: null }),
    ])
    expect(fake.messages.filter(({ options }) => options?.modal === true)).toEqual([])
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('when wt runs outside the main checkout', async () => {
    const { run } = setup()
    await createCheckout(mainCheckout({ path: '/code/elsewhere', dockerStatus: 'stopped' }))
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('when the repository has left the workspace meanwhile', async () => {
    const { run } = setup()
    world.refreshed = []
    script(enter('feature/checkout'), choose('New branch from HEAD'))
    await create()
    expect(run).toHaveBeenCalledTimes(1)
  })
})
