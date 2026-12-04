import type * as vscode from 'vscode'
import type { OperationProcess, OperationRequest } from './operations.js'
import type { Repository } from './repositories.js'
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, FakeLog, ProgressLocation, resetFake } from '../test/vscode.js'
import { WtError, WtNotFoundError } from './cli.js'
import { Operations, showOutput, stderrTail } from './operations.js'

/** A stream that emits what a test writes to it, right away. */
class FakeStream extends EventEmitter {
  encoding?: string

  setEncoding(encoding: string) {
    this.encoding = encoding
    return this
  }
}

/** A wt process that a test controls. */
class FakeProcess extends EventEmitter {
  readonly stdout = new FakeStream()
  readonly stderr = new FakeStream()
  killed = 0

  kill() {
    this.killed++
    return true
  }

  /** Prints progress, as wt does on stderr without a terminal. */
  progress(text: string) {
    this.stderr.emit('data', text)
  }

  /** Prints `stdout` and exits with `code`. */
  exit(code: number | null, stdout = '') {
    if (stdout !== '')
      this.stdout.emit('data', stdout)
    this.emit('close', code, code === null
      ? 'SIGKILL'
      : null)
  }
}

const shop: Repository = {
  commonDir: '/code/shop/.git',
  name: 'shop',
  cwd: '/code/shop',
  folders: ['/code/shop'],
}

function stop(name = 'feature/login'): OperationRequest {
  return {
    repository: shop,
    name,
    args: ['stop', name],
    title: `Stopping ${name}`,
    activity: 'stopping',
  }
}

/** What wt prints on stdout when a command that changed an environment completed. */
function completed(name = 'feature/login') {
  return `${JSON.stringify({
    name,
    action: 'stop',
    completed: true,
    status: 'ready',
    containers: [],
  }, null, 2)}\n`
}

/** What wt prints on stdout when a command failed. */
function failure(code: string, message: string) {
  return `${JSON.stringify({
    error: { code, message },
  })}\n`
}

function setup({ spawn = undefined as ((file: string, args: readonly string[], cwd: string) => OperationProcess) | undefined } = {}) {
  const processes: FakeProcess[] = []
  const spawnProcess = vi.fn(spawn ?? ((_file: string, _args: readonly string[], _cwd: string) => {
    const child = new FakeProcess()
    processes.push(child)
    return child as unknown as OperationProcess
  }))
  const store = {
    refreshEnvironments: vi.fn(async (_commonDir: string, _names: Iterable<string>) => {}),
  }
  const log = new FakeLog()
  const operations = new Operations(() => '/usr/local/bin/wt', store, log as unknown as vscode.LogOutputChannel, spawnProcess)
  return {
    operations,
    processes,
    spawnProcess,
    store,
    log,
  }
}

beforeEach(() => {
  resetFake()
})

describe('operations', () => {
  it('runs wt with JSON output in the repository folder and streams its progress to the notification and the output', async () => {
    const { operations, processes, spawnProcess, log } = setup()
    const running = operations.run(stop())
    expect(spawnProcess).toHaveBeenCalledWith('/usr/local/bin/wt', [
      'stop',
      'feature/login',
      '--format',
      'json',
    ], '/code/shop')
    expect(fake.progress[0].options).toEqual({ location: ProgressLocation.Notification, title: 'Stopping feature/login', cancellable: true })
    const [child] = processes
    expect(child.stderr.encoding).toBe('utf8')
    expect(child.stdout.encoding).toBe('utf8')
    child.progress('Stopping Docker Compose ')
    child.progress('services\n Container wt-1a2b3c-feature--login-app-1  Stopping\r\n\n   \n')
    child.progress(' Container wt-1a2b3c-feature--login-app-1  Stopped')
    child.exit(0, completed())
    await expect(running).resolves.toEqual({
      status: 'completed',
      result: {
        name: 'feature/login',
        action: 'stop',
        completed: true,
        status: 'ready',
        containers: [],
      },
    })
    expect(fake.progress[0].messages).toEqual([
      'Stopping Docker Compose services',
      'Container wt-1a2b3c-feature--login-app-1  Stopping',
      'Container wt-1a2b3c-feature--login-app-1  Stopped',
    ])
    expect(log.lines).toEqual([
      'info /usr/local/bin/wt stop feature/login --format json (in /code/shop)',
      'info Stopping Docker Compose services',
      'info  Container wt-1a2b3c-feature--login-app-1  Stopping',
      'info  Container wt-1a2b3c-feature--login-app-1  Stopped',
    ])
    expect(fake.messages).toEqual([])
  })

  it('shows the environment as busy until it has been refreshed afterwards', async () => {
    const { operations, processes, store } = setup()
    const listener = vi.fn()
    operations.onDidChange(listener)
    let busyWhileRefreshing: string | undefined
    store.refreshEnvironments.mockImplementation(async () => {
      busyWhileRefreshing = operations.activity(shop, 'feature/login')
    })
    const running = operations.run(stop())
    expect(operations.activity(shop, 'feature/login')).toBe('stopping')
    expect(operations.activity(shop, 'fix/cart')).toBeUndefined()
    expect(operations.activity({ ...shop, commonDir: '/code/api/.git' }, 'feature/login')).toBeUndefined()
    expect(listener).toHaveBeenCalledTimes(1)
    processes[0].exit(0, completed())
    await running
    expect(store.refreshEnvironments).toHaveBeenCalledWith('/code/shop/.git', ['feature/login'])
    expect(busyWhileRefreshing).toBe('stopping')
    expect(operations.activity(shop, 'feature/login')).toBeUndefined()
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('shows the error that wt reports, with a button that opens the output', async () => {
    const { operations, processes, store, log } = setup()
    fake.answer = () => showOutput
    const running = operations.run(stop())
    const message = 'Worktree feature/login is busy: it is locked at /code/shop/.git/wt/locks/feature%2Flogin.lock by PID 4242 (wt reset feature/login). Retry when it exits.'
    processes[0].progress(`✗ ${message}\n`)
    processes[0].exit(1, failure('locked', message))
    const outcome = await running
    expect(outcome).toEqual({
      status: 'failed',
      error: new WtError('locked', message),
    })
    expect(outcome.status === 'failed' && outcome.error).toMatchObject({ code: 'locked' })
    expect(fake.messages).toEqual([
      {
        severity: 'error',
        message,
        items: [showOutput],
      },
    ])
    await vi.waitFor(() => expect(log.shown).toBe(1))
    expect(log.lines.slice(-2)).toEqual([
      `info ✗ ${message}`,
      'error Stopping feature/login failed (locked).',
    ])
    expect(store.refreshEnvironments).toHaveBeenCalledTimes(1)
  })

  it('finds the error that wt printed at the end of a long output', async () => {
    const { operations, processes, log } = setup()
    const running = operations.run(stop())
    const message = 'docker compose stop failed (1): Cannot connect to the Docker daemon'
    processes[0].progress(`${'x'.repeat(stderrTail)}\n✗ ${message}\n`)
    processes[0].exit(1, failure('command_failed', message))
    await running
    expect(log.lines.at(-1)).toBe('error Stopping feature/login failed (command_failed).')
  })

  it('leaves the output closed when the error is dismissed', async () => {
    const { operations, processes, log } = setup()
    const running = operations.run(stop())
    processes[0].exit(1, failure('command_failed', 'docker compose stop failed (1): Cannot connect to the Docker daemon'))
    await running
    await Promise.resolve()
    expect(fake.messages).toHaveLength(1)
    expect(log.shown).toBe(0)
  })

  it.each([
    [
      'the last line on stderr when wt reports no error object',
      'Stopping Docker Compose services\nUnknown option --format\n',
      'Usage: wt stop [name]',
      'Unknown option --format',
      'error Stopping feature/login failed (error).',
    ],
    [
      'that wt failed when it printed nothing',
      '',
      '',
      '/usr/local/bin/wt stop feature/login failed.',
      'error Stopping feature/login failed (error): /usr/local/bin/wt stop feature/login failed.',
    ],
  ])('falls back to %s', async (_case, stderr, stdout, message, logged) => {
    const { operations, processes, log } = setup()
    const running = operations.run(stop())
    processes[0].progress(stderr)
    processes[0].exit(2, stdout)
    await expect(running).resolves.toEqual({
      status: 'failed',
      error: new WtError('error', message),
    })
    expect(log.lines.at(-1)).toBe(logged)
  })

  it('fails when a successful run prints no JSON', async () => {
    const { operations, processes } = setup()
    const running = operations.run(stop())
    processes[0].exit(0, 'Stopped feature/login\n')
    await expect(running).resolves.toEqual({
      status: 'failed',
      error: new WtError('error', '/usr/local/bin/wt stop feature/login printed no JSON. Update wt.'),
    })
  })

  it.each(['ENOENT', 'EACCES'])('reports a wt that cannot be started with %s once', async (code) => {
    const { operations, processes, log } = setup()
    const running = operations.run(stop())
    processes[0].emit('error', Object.assign(new Error(`spawn /usr/local/bin/wt ${code}`), { code }))
    processes[0].exit(-2)
    const outcome = await running
    expect(outcome.status === 'failed' && outcome.error).toBeInstanceOf(WtNotFoundError)
    expect(fake.messages.map(({ message }) => message)).toEqual(['Could not run /usr/local/bin/wt. Install wt or set the wt.path setting.'])
    expect(log.lines.at(-1)).toBe('error Stopping feature/login failed: Could not run /usr/local/bin/wt. Install wt or set the wt.path setting.')
  })

  it('reports other errors of the process as they are', async () => {
    const error = Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })
    const { operations, processes } = setup()
    const running = operations.run(stop())
    processes[0].emit('error', error)
    await expect(running).resolves.toEqual({ status: 'failed', error })
  })

  it('reports a program that cannot be spawned at all', async () => {
    const error = new TypeError('The argument \'cwd\' must be a string.')
    const { operations, store } = setup({
      spawn: () => {
        throw error
      },
    })
    await expect(operations.run(stop())).resolves.toEqual({ status: 'failed', error })
    expect(fake.messages.map(({ message }) => message)).toEqual([error.message])
    expect(store.refreshEnvironments).toHaveBeenCalledTimes(1)
  })

  it('reports an error of another command in the output and shows it with the button that opens the output', async () => {
    const { operations, log } = setup()
    fake.answer = () => showOutput
    operations.reportError('Show Details of feature/gone', new WtError('error', 'Worktree feature/gone is not managed by wt.'))
    operations.reportError('Show Logs: feature/login', new Error('spawn EMFILE'))
    expect(log.lines).toEqual([
      'error Show Details of feature/gone failed (error): Worktree feature/gone is not managed by wt.',
      'error Show Logs: feature/login failed: spawn EMFILE',
    ])
    expect(fake.messages).toEqual([
      {
        severity: 'error',
        message: 'Worktree feature/gone is not managed by wt.',
        items: [showOutput],
      },
      {
        severity: 'error',
        message: 'spawn EMFILE',
        items: [showOutput],
      },
    ])
    await vi.waitFor(() => expect(log.shown).toBe(2))
  })

  it('ends wt when the user cancels, and reports no error for it', async () => {
    const { operations, processes, store, log } = setup()
    const running = operations.run(stop())
    processes[0].progress('Stopping Docker Compose services\n')
    fake.progress[0].cancel()
    expect(processes[0].killed).toBe(1)
    processes[0].progress('Interrupted by SIGTERM.\n')
    processes[0].exit(143, failure('interrupted', 'Interrupted by SIGTERM.'))
    await expect(running).resolves.toEqual({ status: 'cancelled' })
    expect(fake.messages).toEqual([])
    expect(log.lines.at(-1)).toBe('info Stopping feature/login was cancelled.')
    expect(store.refreshEnvironments).toHaveBeenCalledTimes(1)
  })

  it('reports the result when wt finished before it could be cancelled', async () => {
    const { operations, processes } = setup()
    const running = operations.run(stop())
    fake.progress[0].cancel()
    processes[0].exit(0, completed())
    await expect(running).resolves.toMatchObject({ status: 'completed' })
  })

  it('stops listening for a cancellation once wt has ended', async () => {
    const { operations, processes } = setup()
    const running = operations.run(stop())
    processes[0].exit(0, completed())
    await running
    fake.progress[0].cancel()
    expect(processes[0].killed).toBe(0)
  })

  it('runs one operation per environment at a time, and others alongside it', async () => {
    const { operations, processes, spawnProcess } = setup()
    const first = operations.run(stop())
    await expect(operations.run({
      ...stop(),
      args: ['restart', 'feature/login'],
      title: 'Restarting feature/login',
    }))
      .resolves
      .toEqual({ status: 'busy' })
    expect(fake.messages).toEqual([
      { severity: 'information', message: 'Stopping feature/login is still in progress.', items: [] },
    ])
    const other = operations.run(stop('fix/cart'))
    expect(spawnProcess).toHaveBeenCalledTimes(2)
    processes[0].exit(0, completed())
    processes[1].exit(0, completed('fix/cart'))
    await Promise.all([first, other])
    const again = operations.run(stop())
    expect(spawnProcess).toHaveBeenCalledTimes(3)
    processes[2].exit(0, completed())
    await again
  })

  it('ends the running operations when it is disposed and writes nothing more', async () => {
    const { operations, processes, store, log } = setup()
    const listener = vi.fn()
    operations.onDidChange(listener)
    const running = operations.run(stop())
    operations.dispose()
    expect(processes[0].killed).toBe(1)
    processes[0].progress('Interrupted by SIGTERM.\n')
    processes[0].exit(143, failure('interrupted', 'Interrupted by SIGTERM.'))
    await expect(running).resolves.toMatchObject({ status: 'failed' })
    expect(log.lines).toHaveLength(1)
    expect(fake.messages).toEqual([])
    expect(store.refreshEnvironments).not.toHaveBeenCalled()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('ends nothing when it is disposed before wt was started', () => {
    const { operations } = setup({
      spawn: () => {
        throw new Error('not started')
      },
    })
    void operations.run(stop())
    expect(() => operations.dispose()).not.toThrow()
  })
})
