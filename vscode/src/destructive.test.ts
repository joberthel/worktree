import type { Mock } from 'vitest'
import type { Environment, Exec } from './cli.js'
import type { Plan } from './destructive.js'
import type { ErrorContext, OperationOutcome, OperationRequest } from './operations.js'
import type { Repository } from './repositories.js'
import type { TerminalCommand } from './terminals.js'
import type { EnvironmentNode, Node } from './tree.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, folder, ProgressLocation, resetFake, Uri } from '../test/vscode.js'
import { WtError } from './cli.js'
import { confirmTitles, registerDestructiveCommands } from './destructive.js'

function environment(name: string, overrides: Partial<Environment> = {}): EnvironmentNode {
  return {
    kind: 'environment',
    repository: {
      commonDir: '/code/shop/.git',
      name: 'shop',
      cwd: '/code/shop',
      folders: ['/code/shop'],
    },
    environment: {
      name,
      branch: name,
      path: `/code/worktrees/${name.replace('/', '--')}`,
      status: 'failed',
      dockerStatus: 'missing',
      projectName: `wt-1a2b3c-${name.replace('/', '--')}`,
      url: null,
      ...overrides,
    },
  }
}

const login = environment('feature/login')

/** The same environment, seen from a window that has its worktree open as its only folder. */
const loginHere: EnvironmentNode = {
  ...login,
  repository: {
    ...login.repository,
    cwd: '/code/worktrees/feature--login',
    folders: ['/code/worktrees/feature--login'],
  },
}

const removePlan: Plan = {
  title: 'Remove worktree feature/login?',
  details: [
    { label: 'Directory', value: '/code/worktrees/feature--login' },
    { label: 'Compose project', value: 'wt-1a2b3c-feature--login' },
    { label: 'Volumes', value: 'wt-1a2b3c-feature--login-0f8e2c1a' },
  ],
  note: 'Uncommitted changes in the worktree and all data in its volumes will be lost. The branch feature/login is kept.',
}

const resetPlan: Plan = {
  title: 'Reset worktree feature/login?',
  details: [
    { label: 'Directory', value: '/code/worktrees/feature--login' },
    { label: 'Replaced paths', value: '.env' },
    { label: 'Recreated volumes', value: 'wt-1a2b3c-feature--login-0f8e2c1a' },
  ],
  note: 'These paths and volumes are overwritten with fresh copies from /code/shop. Other files in the worktree are left alone.',
}

const lockPlan: Plan = {
  title: 'Remove the lock of worktree feature/login?',
  details: [
    { label: 'Lock', value: '/code/shop/.git/wt/locks/feature%2Flogin.lock' },
    { label: 'Status', value: 'Unknown: an older wt version took the lock' },
  ],
  note: 'Remove a lock only when its command no longer runs: two wt commands that change the same worktrees at once can break them.',
}

const repositoryLockPlan: Plan = { ...lockPlan, title: 'Remove the repository lock?' }

/** What `wt … --dry-run --format json` prints, or the error it fails with, by its arguments. */
let answers: Record<string, Plan | Error | object>
let current: EnvironmentNode | undefined
let mainWorktree: string | Error
/** What `git rev-parse --show-toplevel` prints, or the error it fails with. */
let toplevel: string | Error
/** What this window does to an environment, by its name. */
let activities: Map<string, string>
let operations: {
  run: Mock<(request: OperationRequest) => Promise<OperationOutcome<unknown>>>
  reportError: Mock<(title: string, error: Error, context?: ErrorContext) => void>
  activity: Mock<(repository: Repository, name: string) => string | undefined>
}
let json: Mock<(args: readonly string[], cwd: string) => Promise<unknown>>
let exec: Mock<Exec>
let terminals: { run: Mock<(command: TerminalCommand) => void> }

async function run(command: string, node?: Node) {
  await fake.commands.get(command)?.(node)
}

/** Clicks the confirm button of a modal dialog, and closes any other message. */
function confirmDialogs() {
  fake.answer = message => message.options?.modal === true
    ? message.items[0]
    : undefined
}

beforeEach(() => {
  resetFake()
  answers = {}
  current = undefined
  mainWorktree = 'worktree /code/shop\0HEAD 1a2b3c\0branch refs/heads/main\0\0'
  toplevel = '/code/shop\n'
  activities = new Map()
  operations = {
    run: vi.fn(async () => ({
      status: 'completed',
      result: { completed: true },
    }) as const),
    reportError: vi.fn(),
    activity: vi.fn((_repository: Repository, name: string) => activities.get(name)),
  }
  json = vi.fn(async (args: readonly string[]) => {
    const answer = answers[args.join(' ')]
    if (answer instanceof Error)
      throw answer
    return answer === undefined || 'title' in answer
      ? { dryRun: true, plan: answer }
      : answer
  })
  exec = vi.fn<Exec>(async (_file, args) => {
    const answer = args[0] === 'rev-parse'
      ? toplevel
      : mainWorktree
    if (answer instanceof Error)
      throw answer
    return { stdout: answer, stderr: '' }
  })
  terminals = {
    run: vi.fn(),
  }
  registerDestructiveCommands({
    operations,
    wt: { json: json as never },
    exec,
    current: () => current,
    terminals,
  })
})

describe('reset', () => {
  beforeEach(() => {
    answers['reset feature/login --dry-run'] = resetPlan
  })

  it('asks with the plan of wt reset --dry-run, then resets the environment with --force', async () => {
    confirmDialogs()
    await run('wt.reset', login)
    expect(json).toHaveBeenCalledWith(['reset', 'feature/login', '--dry-run'], '/code/shop')
    expect(fake.progress[0].options).toEqual({ location: ProgressLocation.Window, title: 'wt reset feature/login --dry-run' })
    expect(fake.messages).toEqual([
      {
        severity: 'warning',
        message: 'Reset worktree feature/login?',
        items: [confirmTitles.reset],
        options: {
          modal: true,
          detail: [
            'Directory: /code/worktrees/feature--login',
            'Replaced paths: .env',
            'Recreated volumes: wt-1a2b3c-feature--login-0f8e2c1a',
            '',
            'These paths and volumes are overwritten with fresh copies from /code/shop. Other files in the worktree are left alone.',
          ].join('\n'),
        },
      },
    ])
    expect(operations.run).toHaveBeenCalledWith({
      repository: login.repository,
      name: 'feature/login',
      args: ['reset', 'feature/login', '--force'],
      title: 'Resetting feature/login',
      activity: 'resetting',
      node: login,
      retry: expect.any(Function),
    })
  })

  it('says that the environment is busy instead of asking, while this window runs an operation on it', async () => {
    confirmDialogs()
    activities.set('feature/login', 'stopping')
    await run('wt.reset', login)
    await run('wt.remove', login)
    expect(json).not.toHaveBeenCalled()
    expect(fake.messages.map(({ severity, message }) => `${severity}: ${message}`)).toEqual(Array.from({ length: 2 }).fill('information: feature/login is still stopping.'))
    expect(operations.run).not.toHaveBeenCalled()
  })

  it('asks again on Retry', async () => {
    confirmDialogs()
    await run('wt.reset', login)
    await operations.run.mock.calls[0][0].retry?.()
    expect(json).toHaveBeenCalledTimes(2)
    expect(operations.run).toHaveBeenCalledTimes(2)
  })

  it('changes nothing when the user cancels', async () => {
    await run('wt.reset', login)
    expect(fake.messages).toHaveLength(1)
    expect(operations.run).not.toHaveBeenCalled()
  })

  it('reports an error of the dry run with the next steps for the environment', async () => {
    const error = new WtError('locked', 'Worktree feature/login is busy.')
    answers['reset feature/login --dry-run'] = error
    await run('wt.reset', login)
    expect(operations.reportError).toHaveBeenCalledWith('Reset feature/login', error, {
      node: login,
      retry: expect.any(Function),
    })
    expect(fake.messages).toEqual([])
  })

  it('asks to update wt when it prints no plan', async () => {
    answers['reset feature/login --dry-run'] = { name: 'feature/login', action: 'reset', completed: false }
    await run('wt.reset', login)
    expect(operations.reportError).toHaveBeenCalledWith('Reset feature/login', new WtError('error', 'wt reset feature/login --dry-run printed no plan. Update wt.'), expect.anything())
  })

  it('acts on the environment of this window from the Command Palette, and ignores rows that are not environments', async () => {
    confirmDialogs()
    await run('wt.reset')
    await run('wt.reset', { kind: 'failure', id: 'failure', message: 'failed' })
    expect(json).not.toHaveBeenCalled()
    current = login
    await run('wt.reset')
    expect(operations.run).toHaveBeenCalledTimes(1)
  })
})

describe('remove', () => {
  beforeEach(() => {
    answers['rm feature/login --dry-run'] = removePlan
    confirmDialogs()
  })

  it('asks with the plan of wt rm --dry-run as in the mockup, then removes the environment with --force', async () => {
    fake.folders = [
      folder('/code/shop'),
    ]
    await run('wt.remove', login)
    expect(json).toHaveBeenCalledWith(['rm', 'feature/login', '--dry-run'], '/code/shop')
    expect(fake.messages).toEqual([
      {
        severity: 'warning',
        message: 'Remove worktree feature/login?',
        items: [confirmTitles.remove],
        options: {
          modal: true,
          detail: [
            'Directory: /code/worktrees/feature--login',
            'Compose project: wt-1a2b3c-feature--login',
            'Volumes: wt-1a2b3c-feature--login-0f8e2c1a',
            '',
            'Uncommitted changes in the worktree and all data in its volumes will be lost. The branch feature/login is kept.',
          ].join('\n'),
        },
      },
    ])
    expect(operations.run).toHaveBeenCalledWith({
      repository: login.repository,
      name: 'feature/login',
      args: ['rm', 'feature/login', '--force'],
      title: 'Removing feature/login',
      activity: 'removing',
      cwd: '/code/shop',
      node: login,
      retry: expect.any(Function),
    })
    expect(exec).not.toHaveBeenCalled()
    expect(fake.executed).toEqual([])
    expect(fake.folderUpdates).toEqual([])
    await operations.run.mock.calls[0][0].retry?.()
    expect(operations.run).toHaveBeenCalledTimes(2)
  })

  it('runs wt in the main worktree when this window has only the worktree open, says so, and opens the main worktree afterwards', async () => {
    fake.folders = [
      folder('/code/worktrees/feature--login/apps/web'),
    ]
    await run('wt.remove', {
      ...loginHere,
      repository: { ...loginHere.repository, cwd: '/code/worktrees/feature--login/apps/web' },
    })
    expect(exec).toHaveBeenCalledWith('git', [
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ], '/code/worktrees/feature--login/apps/web')
    expect(json).toHaveBeenCalledWith(['rm', 'feature/login', '--dry-run'], '/code/shop')
    expect(fake.messages[0].options?.detail).toMatch(/kept\.\n\nThis window has the worktree open\. \/code\/shop opens in this window afterwards\.$/)
    expect(operations.run.mock.calls[0][0].cwd).toBe('/code/shop')
    expect(fake.executed).toEqual([
      {
        command: 'vscode.openFolder',
        args: [
          Uri.file('/code/shop'),
          { forceReuseWindow: true },
        ],
      },
    ])
  })

  it('closes the folders of the worktree when the window has others', async () => {
    const shop = folder('/code/shop')
    fake.folders = [
      folder('/code/worktrees/feature--login'),
      shop,
      folder('/code/worktrees/feature--login', 'vscode-remote'),
    ]
    await run('wt.remove', login)
    expect(json).toHaveBeenCalledWith(['rm', 'feature/login', '--dry-run'], '/code/shop')
    expect(fake.messages[0].options?.detail).toMatch(/This window has the worktree open\. Its folders are closed afterwards\.$/)
    expect(fake.folderUpdates).toEqual([
      {
        start: 0,
        deleteCount: 3,
        folders: [
          { uri: shop.uri, name: undefined },
          { uri: fake.folders[2].uri, name: undefined },
        ],
      },
    ])
    expect(fake.executed).toEqual([])
  })

  it('closes the folder when the repository is bare, or its main worktree is unknown', async () => {
    fake.folders = [
      folder('/code/worktrees/feature--login'),
    ]
    mainWorktree = 'worktree /code/shop.git\0bare\0\0'
    await run('wt.remove', loginHere)
    expect(json).toHaveBeenLastCalledWith(['rm', 'feature/login', '--dry-run'], '/code/shop.git')
    expect(fake.messages[0].options?.detail).toMatch(/This window has the worktree open\. The folder is closed afterwards\.$/)
    expect(fake.executed).toEqual([
      { command: 'workbench.action.closeFolder', args: [] },
    ])
    mainWorktree = new Error('fatal: not a git repository')
    await run('wt.remove', loginHere)
    expect(json).toHaveBeenLastCalledWith(['rm', 'feature/login', '--dry-run'], '/code/worktrees/feature--login')
    expect(fake.executed).toHaveLength(2)
  })

  it('leaves the window alone when the removal did not complete, or the window has closed the worktree meanwhile', async () => {
    fake.folders = [
      folder('/code/worktrees/feature--login'),
    ]
    operations.run.mockResolvedValueOnce({
      status: 'failed',
      error: new WtError('command_failed', 'docker failed'),
    })
    await run('wt.remove', loginHere)
    operations.run.mockImplementationOnce(async () => {
      fake.folders = [
        folder('/code/shop'),
      ]
      return {
        status: 'completed',
        result: { completed: true },
      }
    })
    await run('wt.remove', loginHere)
    expect(fake.executed).toEqual([])
    expect(fake.folderUpdates).toEqual([])
  })

  it('removes an environment without a worktree directory', async () => {
    fake.folders = [
      folder('/code/shop'),
    ]
    await run('wt.remove', environment('feature/login', { path: null }))
    expect(fake.messages[0].options?.detail).toMatch(/kept\.$/)
    expect(operations.run).toHaveBeenCalledTimes(1)
  })

  it('changes nothing when the user cancels, and reports an error of the dry run', async () => {
    fake.answer = () => undefined
    await run('wt.remove', login)
    expect(operations.run).not.toHaveBeenCalled()
    const error = new WtError('not_found', 'No managed worktree named feature/login.')
    answers['rm feature/login --dry-run'] = error
    await run('wt.remove', login)
    expect(operations.reportError).toHaveBeenCalledWith('Remove feature/login', error, {
      node: login,
      retry: expect.any(Function),
    })
  })
})

describe('unlock', () => {
  beforeEach(() => {
    confirmDialogs()
  })

  it('asks with the lock that wt unlock --dry-run shows, then removes it with --force', async () => {
    answers['unlock feature/login --dry-run'] = lockPlan
    await run('wt.unlock', login)
    expect(fake.messages[0]).toMatchObject({
      message: 'Remove the lock of worktree feature/login?',
      items: [confirmTitles.unlock],
      options: { modal: true },
    })
    expect(operations.run).toHaveBeenCalledWith({
      repository: login.repository,
      name: 'feature/login',
      args: ['unlock', 'feature/login', '--force'],
      title: 'Unlocking feature/login',
      activity: 'unlocking',
      retry: expect.any(Function),
    })
    await operations.run.mock.calls[0][0].retry?.()
    expect(json).toHaveBeenCalledTimes(2)
  })

  it('offers the repository lock when the environment has none', async () => {
    answers['unlock feature/login --dry-run'] = new WtError('not_locked', 'Worktree feature/login is not locked.')
    answers['unlock --repository --dry-run'] = repositoryLockPlan
    await run('wt.unlock', login)
    expect(fake.messages[0].message).toBe('Remove the repository lock?')
    expect(operations.run).toHaveBeenCalledWith(expect.objectContaining({
      args: ['unlock', '--repository', '--force'],
      title: 'Unlocking the repository of feature/login',
    }))
  })

  it('shows the error of its button again when neither lock exists, because that names another lock', async () => {
    answers['unlock feature/login --dry-run'] = new WtError('not_locked', 'Worktree feature/login is not locked.')
    answers['unlock --repository --dry-run'] = new WtError('not_locked', 'Worktree operations are not locked.')
    const cause = new WtError('locked', 'Worktree main is busy: it is locked at /code/shop/.git/wt/locks/main.lock. Remove the lock with wt unlock main.')
    await fake.commands.get('wt.unlock')?.(login, cause)
    expect(operations.reportError).toHaveBeenCalledWith('Unlock feature/login', cause, {})
    expect(fake.messages).toEqual([])
  })

  it('says so when nothing is locked', async () => {
    answers['unlock feature/login --dry-run'] = new WtError('not_locked', 'Worktree feature/login is not locked.')
    answers['unlock --repository --dry-run'] = new WtError('not_locked', 'Worktree operations are not locked.')
    await run('wt.unlock', login)
    expect(fake.messages.map(({ severity, message }) => `${severity}: ${message}`)).toEqual(['information: Neither feature/login nor its repository is locked.'])
    expect(operations.run).not.toHaveBeenCalled()
  })

  it('reports other errors without offering Unlock again, and changes nothing when the user cancels', async () => {
    const error = new WtError('locked', 'The lock at /code/shop/.git/wt/locks/feature%2Flogin.lock is held by PID 4242, which still runs. Retry when it exits.')
    answers['unlock feature/login --dry-run'] = error
    await run('wt.unlock', login)
    expect(operations.reportError).toHaveBeenCalledWith('Unlock feature/login', error, {
      retry: expect.any(Function),
    })
    answers['unlock feature/login --dry-run'] = lockPlan
    fake.answer = () => undefined
    await run('wt.unlock', login)
    expect(operations.run).not.toHaveBeenCalled()
  })
})

describe('start the source project', () => {
  it('runs docker compose up -d in a terminal at the top level of the checkout that wt ran in', async () => {
    toplevel = '/code/worktrees/feature--login\n'
    await fake.commands.get('wt.startSourceProject')?.(login.repository, '/code/worktrees/feature--login/apps/web')
    expect(exec).toHaveBeenCalledWith('git', ['rev-parse', '--show-toplevel'], '/code/worktrees/feature--login/apps/web')
    expect(terminals.run).toHaveBeenCalledWith({
      repository: login.repository,
      program: 'docker',
      cwd: '/code/worktrees/feature--login',
      args: ['compose', 'up', '-d'],
      name: 'Compose: up -d (feature--login)',
      icon: 'terminal',
      focus: false,
      shell: false,
    })
  })

  it('runs in the folder itself when Git cannot tell its checkout, or prints nothing', async () => {
    toplevel = new Error('fatal: this operation must be run in a work tree')
    await fake.commands.get('wt.startSourceProject')?.(login.repository, '/code/shop.git')
    toplevel = ''
    await fake.commands.get('wt.startSourceProject')?.(login.repository, '/code/shop')
    expect(terminals.run.mock.calls.map(([command]) => command.cwd)).toEqual(['/code/shop.git', '/code/shop'])
  })
})
