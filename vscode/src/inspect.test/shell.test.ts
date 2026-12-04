import type { FakeQuickPick } from '../../test/vscode.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { inspect, login, run, serviceRow } from '../../test/inspect.js'
import { container, info } from '../../test/tree.js'
import { fake, resetFake } from '../../test/vscode.js'
import { WtError } from '../cli.js'
import { shellScript } from '../inspect.js'

/**
 * What `wt info` reports: a running app, a stopped database, two running
 * workers, and a running one-off container of app. The tree labels the app
 * container `app-1`, because the one-off container belongs to app too.
 */
const details = info({
  containers: [
    container(),
    container({
      name: 'wt-1a2b3c-feature--login-database-1',
      service: 'database',
      state: 'exited',
      status: 'Exited (0) 2 days ago',
      urls: [],
    }),
    container({
      name: 'wt-1a2b3c-feature--login-worker-1',
      service: 'worker',
      status: 'Up 2 hours',
      urls: [],
    }),
    container({
      name: 'wt-1a2b3c-feature--login-worker-2',
      service: 'worker',
      number: 2,
      status: 'Up 5 minutes',
      urls: [],
    }),
    container({
      name: 'wt-1a2b3c-feature--login-app-run-3f2a1c9d8e7b',
      number: null,
      oneOff: true,
      urls: [],
    }),
  ],
})

beforeEach(() => {
  resetFake()
})

describe('open shell in service', () => {
  it('offers the running containers that Compose can reach, labelled as in the tree, and opens a shell in the one picked', async () => {
    const context = inspect(details)
    fake.pick = ({ items }: FakeQuickPick) => items[2]
    await run('wt.openShell', login)
    expect(fake.quickPicks.map(({ items, options }) => ({
      items: items.map(({ label, description }) => ({ label, description })),
      options,
    }))).toEqual([
      {
        items: [
          { label: 'app-1', description: 'Up 2 hours (healthy)' },
          { label: 'worker-1', description: 'Up 2 hours' },
          { label: 'worker-2', description: 'Up 5 minutes' },
        ],
        options: { title: 'Open Shell in Service: feature/login', placeHolder: 'Select a running service' },
      },
    ])
    expect(context.terminals.run.mock.calls).toEqual([
      [
        {
          repository: login.repository,
          args: [
            'docker',
            'feature/login',
            '--',
            'exec',
            '--index',
            '2',
            'worker',
            'sh',
            '-c',
            shellScript,
          ],
          name: 'Shell: worker-2 (feature/login)',
          icon: 'terminal',
          focus: true,
          shell: true,
        },
      ],
    ])
  })

  it('starts bash when the container has it, and sh otherwise, with a fixed script', () => {
    expect(shellScript).toBe('if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi')
  })

  it('says so when no service runs', async () => {
    const context = inspect(info({
      containers: [
        container({ state: 'exited', status: 'Exited (0) 2 days ago' }),
      ],
    }))
    await run('wt.openShell', login)
    expect(fake.messages).toEqual([
      { severity: 'information', message: 'No service of feature/login is running.', items: [] },
    ])
    expect(context.terminals.run).not.toHaveBeenCalled()
  })

  it('reports why wt info failed', async () => {
    const error = new WtError('error', 'Worktree feature/login is not managed by wt.')
    const context = inspect(error)
    await run('wt.openShell', login)
    expect(context.reportError).toHaveBeenCalledWith('Open Shell in Service: feature/login', error, {
      node: login,
      retry: expect.any(Function),
    })
    await context.reportError.mock.calls[0][2].retry?.()
    expect(context.info).toHaveBeenCalledTimes(2)
  })

  it('acts on the environment of this window when it runs from the Command Palette', async () => {
    const context = inspect(details)
    context.current.mockReturnValue(login)
    fake.pick = ({ items }: FakeQuickPick) => items[0]
    await run('wt.openShell')
    expect(context.terminals.run).toHaveBeenCalledWith(expect.objectContaining({
      args: [
        'docker',
        'feature/login',
        '--',
        'exec',
        'app',
        'sh',
        '-c',
        shellScript,
      ],
      name: 'Shell: app-1 (feature/login)',
    }))
  })
})

describe('open shell in a service row', () => {
  it('opens a shell in the container of the row without asking, in the terminal that the picker uses for it', async () => {
    const context = inspect(details)
    await run('wt.openServiceShell', serviceRow(container({ name: 'wt-1a2b3c-feature--login-worker-1', service: 'worker' }), 'worker-1', { service: 'worker', index: 1 }))
    fake.pick = ({ items }: FakeQuickPick) => items[1]
    await run('wt.openShell', login)
    const [[row], [picked]] = context.terminals.run.mock.calls
    expect(row).toEqual({
      repository: login.repository,
      args: [
        'docker',
        'feature/login',
        '--',
        'exec',
        '--index',
        '1',
        'worker',
        'sh',
        '-c',
        shellScript,
      ],
      name: 'Shell: worker-1 (feature/login)',
      icon: 'terminal',
      focus: true,
      shell: true,
    })
    expect(picked).toEqual(row)
  })

  it('does nothing for a one-off container, which Compose cannot reach, and for other rows', async () => {
    const context = inspect(details)
    await run('wt.openServiceShell', serviceRow(container({ name: 'wt-1a2b3c-feature--login-app-run-3f2a1c9d8e7b' }), 'app-run-3f2a1c9d8e7b', undefined))
    await run('wt.openServiceShell', login)
    await run('wt.openServiceShell')
    expect(context.terminals.run).not.toHaveBeenCalled()
  })
})
