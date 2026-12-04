import type { FakeQuickPick } from '../../test/vscode.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { inspect, login, run, serviceRow } from '../../test/inspect.js'
import { container, info } from '../../test/tree.js'
import { fake, resetFake } from '../../test/vscode.js'
import { WtError } from '../cli.js'
import { logLines } from '../inspect.js'

/** What `wt info` reports: app, database, two workers, and a one-off container of app. */
const details = info({
  containers: [
    container(),
    container({
      name: 'wt-1a2b3c-feature--login-database-1',
      service: 'database',
      status: 'Up 2 hours',
      urls: [],
    }),
    container({ name: 'wt-1a2b3c-feature--login-worker-1', service: 'worker', urls: [] }),
    container({
      name: 'wt-1a2b3c-feature--login-worker-2',
      service: 'worker',
      number: 2,
      state: 'exited',
      status: 'Exited (137) 1 minute ago',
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

/** The arguments of wt that follow the logs of feature/login. */
const follow = [
  'docker',
  'feature/login',
  '--',
  'logs',
  '--follow',
  '--tail',
  String(logLines),
]

beforeEach(() => {
  resetFake()
})

describe('show logs', () => {
  it('offers all services and each service in the order of wt info, and follows the logs of the one picked', async () => {
    const context = inspect(details)
    fake.pick = ({ items }: FakeQuickPick) => items[1]
    await run('wt.showLogs', login)
    expect(context.info).toHaveBeenCalledWith(login.repository, 'feature/login')
    expect(fake.quickPicks).toEqual([
      {
        items: [
          { label: 'All services', description: 'app, database, worker' },
          { label: 'app', description: 'Up 2 hours (healthy)', service: 'app' },
          { label: 'database', description: 'Up 2 hours', service: 'database' },
          { label: 'worker', description: '2 containers', service: 'worker' },
        ],
        options: { title: 'Show Logs: feature/login', placeHolder: 'Select a service' },
      },
    ])
    expect(context.terminals.run.mock.calls).toEqual([
      [
        {
          repository: login.repository,
          args: [...follow, 'app'],
          name: 'Logs: app (feature/login)',
          icon: 'output',
          focus: false,
          shell: false,
        },
      ],
    ])
  })

  it('follows the logs of all services', async () => {
    const context = inspect(details)
    fake.pick = ({ items }: FakeQuickPick) => items[0]
    await run('wt.showLogs', login)
    expect(context.terminals.run).toHaveBeenCalledWith(expect.objectContaining({
      args: follow,
      name: 'Logs: feature/login',
    }))
  })

  it('offers every service when an older wt does not tell one-off containers apart', async () => {
    const old = (overrides: Parameters<typeof container>[0]) => {
      const { number: _number, oneOff: _oneOff, ...rest } = container(overrides)
      return rest
    }
    inspect(info({
      containers: [
        old({}),
        old({ name: 'wt-1a2b3c-feature--login-app-run-3f2a1c9d8e7b', status: 'Up 1 minute' }),
      ],
    }))
    await run('wt.showLogs', login)
    expect(fake.quickPicks[0].items).toEqual([
      { label: 'All services', description: 'app' },
      { label: 'app', description: '2 containers', service: 'app' },
    ])
  })

  it('runs nothing when the picker is closed', async () => {
    const context = inspect(details)
    await run('wt.showLogs', login)
    expect(fake.quickPicks).toHaveLength(1)
    expect(context.terminals.run).not.toHaveBeenCalled()
  })

  it('says so when the environment has no containers whose logs Compose can show', async () => {
    const context = inspect(info({
      containers: [
        container({ name: 'wt-1a2b3c-feature--login-migration', number: null, oneOff: true }),
      ],
    }))
    await run('wt.showLogs', login)
    expect(fake.quickPicks).toEqual([])
    expect(fake.messages).toEqual([
      { severity: 'information', message: 'feature/login has no containers.', items: [] },
    ])
    expect(context.terminals.run).not.toHaveBeenCalled()
  })

  it('reports why wt info failed', async () => {
    const error = new WtError('command_failed', 'docker ps failed (1): Cannot connect to the Docker daemon')
    const context = inspect(error)
    await run('wt.showLogs', login)
    expect(context.reportError).toHaveBeenCalledWith('Show Logs: feature/login', error, {
      node: login,
      retry: expect.any(Function),
    })
    expect(fake.messages).toEqual([])
    expect(context.terminals.run).not.toHaveBeenCalled()
    await context.reportError.mock.calls[0][2].retry?.()
    expect(context.info).toHaveBeenCalledTimes(2)
  })

  it('acts on the environment of this window when it runs from the Command Palette', async () => {
    const context = inspect(details)
    await run('wt.showLogs')
    expect(context.info).not.toHaveBeenCalled()
    context.current.mockReturnValue(login)
    fake.pick = ({ items }: FakeQuickPick) => items[2]
    await run('wt.showLogs')
    expect(context.terminals.run).toHaveBeenCalledWith(expect.objectContaining({
      args: [...follow, 'database'],
    }))
  })

  it('ignores rows that are not environments', async () => {
    const context = inspect(details)
    await run('wt.showLogs', serviceRow(container(), 'app', { service: 'app' }))
    expect(context.info).not.toHaveBeenCalled()
  })
})

describe('show logs of a service row', () => {
  it('follows the logs of the service without asking, in the terminal that the picker uses for it', async () => {
    const context = inspect(details)
    await run('wt.showServiceLogs', serviceRow(container(), 'app', { service: 'app' }))
    fake.pick = ({ items }: FakeQuickPick) => items[1]
    await run('wt.showLogs', login)
    const [[row], [picked]] = context.terminals.run.mock.calls
    expect(row).toEqual({
      repository: login.repository,
      args: [...follow, 'app'],
      name: 'Logs: app (feature/login)',
      icon: 'output',
      focus: false,
      shell: false,
    })
    expect(picked).toEqual(row)
    expect(context.info).toHaveBeenCalledTimes(1)
  })

  it('follows the logs of one container of a service with several', async () => {
    const context = inspect(details)
    await run('wt.showServiceLogs', serviceRow(container({ name: 'wt-1a2b3c-feature--login-worker-2', service: 'worker' }), 'worker-2', { service: 'worker', index: 2 }))
    expect(context.terminals.run).toHaveBeenCalledWith(expect.objectContaining({
      args: [...follow, '--index', '2', 'worker'],
      name: 'Logs: worker-2 (feature/login)',
    }))
  })

  it('does nothing for a one-off container, which Compose cannot reach, and for other rows', async () => {
    const context = inspect(details)
    await run('wt.showServiceLogs', serviceRow(container({ name: 'wt-1a2b3c-feature--login-app-run-3f2a1c9d8e7b' }), 'app-run-3f2a1c9d8e7b', undefined))
    await run('wt.showServiceLogs', login)
    await run('wt.showServiceLogs')
    expect(context.terminals.run).not.toHaveBeenCalled()
  })
})
