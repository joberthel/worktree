import type { Mock } from 'vitest'
import type { Environment } from '../cli.js'
import type { OperationRequest } from '../operations.js'
import type { EnvironmentNode, MainNode, Node } from '../tree.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mainCheckout } from '../../test/tree.js'
import { fake, resetFake, Uri } from '../../test/vscode.js'
import { copiedMessageTimeout, registerCommands } from '../commands.js'

function environment(name: string, overrides: Partial<Environment> = {}): EnvironmentNode {
  return {
    kind: 'environment',
    repository: {
      commonDir: '/code/shop/.git',
      realCommonDir: '/code/shop/.git',
      name: 'shop',
      cwd: '/code/shop',
      folders: ['/code/shop'],
    },
    environment: {
      name,
      branch: name,
      path: `/code/worktrees/${name.replace('/', '--')}`,
      status: 'ready',
      dockerStatus: 'stopped',
      projectName: `wt-1a2b3c-${name.replace('/', '--')}`,
      url: null,
      ...overrides,
    },
  }
}

const login = environment('feature/login')

let chosen: EnvironmentNode | undefined
let operations: { run: Mock<(request: OperationRequest) => Promise<unknown>> }
let reveal: Mock<(node: EnvironmentNode) => Promise<void>>
let choose: Mock<(command: string) => Promise<EnvironmentNode | undefined>>

async function run(command: string, node?: Node) {
  await fake.commands.get(command)?.(node)
}

beforeEach(() => {
  resetFake()
  chosen = undefined
  operations = {
    run: vi.fn(async () => ({ status: 'completed', result: {} })),
  }
  reveal = vi.fn(async () => {})
  choose = vi.fn(async () => chosen)
  registerCommands({
    operations,
    choose,
    reveal,
  })
})

describe('lifecycle commands', () => {
  it.each([
    [
      'wt.start',
      'start',
      'Starting feature/login',
      'starting',
    ],
    [
      'wt.stop',
      'stop',
      'Stopping feature/login',
      'stopping',
    ],
    [
      'wt.restart',
      'restart',
      'Restarting feature/login',
      'restarting',
    ],
  ])('%s runs wt %s for the environment of the row', async (command, action, title, activity) => {
    await run(command, login)
    expect(operations.run).toHaveBeenCalledWith({
      repository: login.repository,
      name: 'feature/login',
      args: [action, 'feature/login'],
      title,
      activity,
      node: login,
      retry: expect.any(Function),
    })
    await operations.run.mock.calls[0][0].retry?.()
    expect(operations.run).toHaveBeenCalledTimes(2)
    expect(operations.run.mock.calls[1][0]).toMatchObject({
      args: [action, 'feature/login'],
    })
  })

  it('acts on the environment it asks for when it runs from the Command Palette', async () => {
    await run('wt.stop')
    expect(operations.run).not.toHaveBeenCalled()
    chosen = environment('fix/cart')
    await run('wt.stop')
    expect(operations.run).toHaveBeenCalledWith(expect.objectContaining({
      name: 'fix/cart',
      args: ['stop', 'fix/cart'],
    }))
    expect(choose).toHaveBeenCalledWith('wt.stop')
  })

  it('ignores rows that are not environments', async () => {
    chosen = login
    await run('wt.start', {
      kind: 'volume',
      id: 'volume',
      name: 'db-data',
      volume: 'wt-1a2b3c-feature--login-0f8e2c1a',
    })
    expect(operations.run).not.toHaveBeenCalled()
  })
})

describe('lifecycle commands of the main checkout', () => {
  const main: MainNode = {
    kind: 'main',
    repository: login.repository,
    main: mainCheckout(),
  }

  it.each([
    [
      'wt.start',
      [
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
      'Starting shop: docker compose up -d',
      'starting',
    ],
    [
      'wt.stop',
      ['compose', '-p', 'shop', 'stop'],
      'Stopping shop: docker compose stop',
      'stopping',
    ],
    [
      'wt.restart',
      ['compose', '-p', 'shop', 'restart'],
      'Restarting shop: docker compose restart',
      'restarting',
    ],
  ])('%s runs docker compose for its project in its project directory', async (command, args, title, activity) => {
    await run(command, main)
    expect(operations.run).toHaveBeenCalledWith({
      repository: login.repository,
      name: ':main:/code/shop',
      program: 'docker',
      args,
      cwd: '/code/shop',
      title,
      activity,
    })
    expect(choose).not.toHaveBeenCalled()
  })

  it('has nothing to stop without a project', async () => {
    await run('wt.stop', {
      ...main,
      main: mainCheckout({ projectName: null }),
    })
    expect(operations.run).not.toHaveBeenCalled()
  })

  it('opens and copies the path of the main checkout', async () => {
    await run('wt.openInIntegratedTerminal', main)
    await run('wt.copyPath', main)
    expect(fake.terminals.map(terminal => terminal.options)).toEqual([
      { cwd: '/code/shop' },
    ])
    expect(fake.clipboard).toBe('/code/shop')
  })
})

describe('open commands', () => {
  it('opens the worktree in a new window or in this one', async () => {
    await run('wt.openInNewWindow', login)
    await run('wt.openInCurrentWindow', login)
    expect(fake.executed).toEqual([
      {
        command: 'vscode.openFolder',
        args: [
          Uri.file('/code/worktrees/feature--login'),
          { forceNewWindow: true },
        ],
      },
      {
        command: 'vscode.openFolder',
        args: [
          Uri.file('/code/worktrees/feature--login'),
          { forceReuseWindow: true },
        ],
      },
    ])
  })

  it('opens an integrated terminal in the worktree, from the row and from the Command Palette', async () => {
    await run('wt.openInIntegratedTerminal', login)
    chosen = environment('fix/cart')
    await run('wt.openTerminal')
    expect(fake.terminals.map(terminal => [terminal.options, terminal.shown])).toEqual([
      [
        { cwd: '/code/worktrees/feature--login' },
        1,
      ],
      [
        { cwd: '/code/worktrees/fix--cart' },
        1,
      ],
    ])
  })

  it.each(['wt.revealInFinder', 'wt.revealInFileExplorer', 'wt.openContainingFolder'])('%s reveals the worktree in the file manager', async (command) => {
    await run(command, login)
    expect(fake.executed).toEqual([
      {
        command: 'revealFileInOS',
        args: [
          Uri.file('/code/worktrees/feature--login'),
        ],
      },
    ])
  })

  it('copies the path of the worktree and names what it copied', async () => {
    await run('wt.copyPath', login)
    expect(fake.clipboard).toBe('/code/worktrees/feature--login')
    expect(fake.statusBarMessages).toEqual([
      { text: 'Copied Path', timeout: copiedMessageTimeout },
    ])
  })

  it('does nothing for an environment without a path, or without an environment', async () => {
    const pathless = environment('feature/login', { path: null })
    for (const command of [
      'wt.openInNewWindow',
      'wt.openInCurrentWindow',
      'wt.openTerminal',
      'wt.revealInFinder',
      'wt.copyPath',
    ]) {
      await run(command, pathless)
      await run(command)
    }
    expect(fake.executed).toEqual([])
    expect(fake.terminals).toEqual([])
    expect(fake.clipboard).toBe('')
  })
})

describe('reveal', () => {
  it('shows an environment in the Worktrees view, or the one it asks for', async () => {
    await run('wt.reveal')
    expect(reveal).not.toHaveBeenCalled()
    await run('wt.reveal', login)
    chosen = environment('fix/cart')
    await run('wt.reveal')
    expect(reveal.mock.calls).toEqual([
      [login],
      [chosen],
    ])
  })
})
