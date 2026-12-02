import type { MockInstance } from 'vitest'
import type { ConfirmationHandler, ConfirmationRequest } from './operations/confirmation.js'
import type { ProgressReporter } from './operations/progress.js'
import { resolve } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  composeOperation: vi.fn(),
  createEnvironment: vi.fn(),
  inspectEnvironment: vi.fn(),
  listEnvironmentNames: vi.fn(),
  listEnvironments: vi.fn(),
  removeEnvironment: vi.fn(),
  resetEnvironment: vi.fn(),
  resolveEnvironmentName: vi.fn(),
  runningEnvironmentNames: vi.fn(),
}))

vi.mock('./operations/commands.js', () => mocks)

describe('cLI dispatch', () => {
  const originalArgv = process.argv
  const originalListeners = new Set(process.stdout.listeners('error'))

  let stdout: MockInstance
  let stderr: MockInstance

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    mocks.resolveEnvironmentName.mockImplementation(async (name?: string) => name ?? 'detected')
    mocks.composeOperation.mockResolvedValue(undefined)
    process.exitCode = 0
  })

  afterEach(() => {
    vi.restoreAllMocks()
    process.argv = originalArgv
    process.exitCode = 0
    for (const listener of process.stdout.listeners('error')) {
      if (!originalListeners.has(listener))
        process.stdout.off('error', listener)
    }
  })

  async function cli(...args: string[]) {
    process.argv = ['node', 'wt', ...args]
    await import('./cli.js')
  }

  /** The handler wt installed for `signal`, called directly so the test runner never sees the signal. */
  function signalHandler(signal: 'SIGINT' | 'SIGTERM') {
    return process.listeners(signal).at(-1) as () => void
  }

  it.each([
    [],
    ['--'],
  ])('dispatches Compose just once, including after --', async (...prefix) => {
    await cli(...prefix, 'docker', 'feature', '--', 'exec', 'app', 'sh')
    expect(mocks.composeOperation).toHaveBeenCalledExactlyOnceWith('feature', 'docker', ['exec', 'app', 'sh'], process.cwd())
    expect(stdout).not.toHaveBeenCalled()
  })

  it('detects the current worktree when the name is omitted', async () => {
    await cli('docker', '--', 'ps')
    expect(mocks.resolveEnvironmentName).toHaveBeenCalledWith(undefined, process.cwd())
    expect(mocks.composeOperation).toHaveBeenCalledWith('detected', 'docker', ['ps'], process.cwd())
  })

  it('prints Compose usage when arguments are missing', async () => {
    await cli('docker', 'feature', '--')
    expect(process.exitCode).toBe(2)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Usage: wt docker'))
  })

  it('returns the Compose exit status quietly', async () => {
    const { ProcessFailure: Failure } = await import('./operations/process.js')
    mocks.composeOperation.mockRejectedValueOnce(new Failure('docker', 'compose', 42, null, ''))
    await cli('docker', '--', 'ps')
    expect(process.exitCode).toBe(42)
    expect(stderr).not.toHaveBeenCalled()
  })

  it('formats an unexpected command failure', async () => {
    mocks.composeOperation.mockRejectedValueOnce(new Error('cannot start docker'))
    await cli('docker', '--', 'ps')
    expect(process.exitCode).toBe(1)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('cannot start docker'))
  })

  it('accepts create options and prints only the result to stdout', async () => {
    mocks.createEnvironment.mockImplementation(async (_name, _options, _cwd, report) => {
      report({ label: 'Preparing', status: 'started' })
      return { path: '/feature', projectName: 'test' }
    })
    await cli('create', 'feature', '--branch', 'origin/topic')
    expect(mocks.createEnvironment).toHaveBeenCalledWith('feature', { branch: 'origin/topic', from: undefined }, process.cwd(), expect.any(Function))
    expect(stderr).toHaveBeenCalledWith('Preparing\n')
    expect(stdout.mock.calls).toEqual([
      ['✓ Created feature at /feature (test)\n'],
    ])
  })

  it('shows the recorded failure and volume binding in info', async () => {
    mocks.inspectEnvironment.mockResolvedValue({
      name: 'topic',
      branch: 'topic',
      status: 'failed',
      path: '/topic',
      projectName: 'topic',
      error: 'copy failed',
      containers: [
        {
          name: 'topic-app-1',
          service: 'app',
          state: 'running',
          status: 'Up 1 minute',
        },
      ],
      volumes: { db: 'db-clone' },
    })
    await cli('info', 'topic')
    expect(stdout).toHaveBeenCalledWith(expect.stringContaining('copy failed'))
    expect(stdout).toHaveBeenCalledWith(expect.stringContaining('db → db-clone'))
  })

  it('lists the options of a command in its help', async () => {
    await cli('create', '--help')
    const [[output]] = stdout.mock.calls as [[string]]
    expect(output).toContain('Options:\n  --branch <branch>        Check out an existing local or remote branch\n  --from <ref>  ')
    expect(output).toContain('  -w, --working-dir <dir>  Run as if wt was started in <dir>\n  --format <text|json>     Output format')
  })

  it('lists an empty repository', async () => {
    mocks.listEnvironments.mockResolvedValue([])
    await cli('ls')
    expect(stdout).toHaveBeenCalledWith(expect.stringContaining('No managed worktrees'))
  })

  it('passes force to reset', async () => {
    mocks.resetEnvironment.mockResolvedValue(true)
    await cli('reset', '--force')
    expect(mocks.resetEnvironment).toHaveBeenCalledWith('detected', process.cwd(), true, undefined, expect.any(Function))
    expect(stdout).toHaveBeenCalledWith('✓ Reset detected\n')
  })

  it('reports declined removal without a failure status', async () => {
    mocks.removeEnvironment.mockResolvedValue(false)
    await cli('rm', 'topic')
    expect(stdout).toHaveBeenCalledWith('Removal cancelled\n')
    expect(process.exitCode).toBe(0)
  })

  it('starts services for the current managed worktree', async () => {
    await cli('start')
    expect(mocks.composeOperation).toHaveBeenCalledWith('detected', 'start', [], process.cwd(), expect.any(Function))
    expect(stdout).toHaveBeenCalledWith('✓ Started detected\n')
  })

  it('shows help after a worktree name without dispatching Compose', async () => {
    await cli('docker', 'feature', '-h')
    expect(stdout).toHaveBeenCalledWith(expect.stringContaining('Usage: wt docker'))
    expect(mocks.composeOperation).not.toHaveBeenCalled()
  })

  it('supports help for a named command', async () => {
    await cli('help', 'reset')
    expect(stdout).toHaveBeenCalledWith(expect.stringContaining('Usage: wt reset'))
  })

  it('prints the create result as JSON', async () => {
    mocks.createEnvironment.mockResolvedValue({ path: '/feature', projectName: 'test' })
    await cli('create', 'feature', '--format=json')
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      name: 'feature',
      action: 'create',
      completed: true,
      path: '/feature',
      projectName: 'test',
    })
  })

  it('lists environments as JSON with null for missing values', async () => {
    mocks.listEnvironments.mockResolvedValue([
      {
        name: 'a',
        branch: '',
        path: '/a',
        status: 'ready',
        dockerStatus: 'running',
        projectName: 'wt-a',
        overridePath: '/internal',
      },
    ])
    await cli('ls', '--format', 'json')
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual([
      {
        name: 'a',
        branch: null,
        path: '/a',
        status: 'ready',
        dockerStatus: 'running',
        projectName: 'wt-a',
        url: null,
      },
    ])
  })

  it('filters the list', async () => {
    mocks.listEnvironments.mockResolvedValue([
      {
        name: 'a',
        branch: 'feature/a',
        path: '/a',
        status: 'ready',
        dockerStatus: 'running',
        projectName: 'wt-a',
      },
      {
        name: 'b',
        branch: 'feature/b',
        path: '/b',
        status: 'ready',
        dockerStatus: 'stopped',
        projectName: 'wt-b',
      },
      {
        name: 'c',
        branch: 'main',
        path: '/c',
        status: 'ready',
        dockerStatus: 'running (1 exited)',
        projectName: 'wt-c',
      },
    ])
    await cli('ls', '--filter', 'state=running', '--filter=branch=feature/', '--format=json')
    expect((JSON.parse(stdout.mock.calls[0][0] as string) as { name: string }[]).map(({ name }) => name)).toEqual(['a'])
  })

  it('says when no environment matches the filter', async () => {
    mocks.listEnvironments.mockResolvedValue([
      {
        name: 'a',
        branch: 'a',
        path: '/a',
        status: 'ready',
        dockerStatus: 'stopped',
        projectName: 'wt-a',
      },
    ])
    await cli('ls', '--filter', 'state=running')
    expect(stdout).toHaveBeenCalledWith('No managed worktrees match the filter.\n')
  })

  it('rejects an invalid filter before listing', async () => {
    await cli('ls', '--filter', 'colour=red')
    expect(process.exitCode).toBe(2)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Unknown filter colour=red'))
    expect(mocks.listEnvironments).not.toHaveBeenCalled()
  })

  it('prints an empty list as a JSON array', async () => {
    mocks.listEnvironments.mockResolvedValue([])
    await cli('ls', '--format=json')
    expect(stdout).toHaveBeenCalledWith('[]\n')
  })

  it('reports a cancelled removal as incomplete in JSON', async () => {
    mocks.removeEnvironment.mockResolvedValue(false)
    await cli('rm', 'topic', '--format=json')
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({ name: 'topic', action: 'rm', completed: false })
  })

  it('prints a Compose action result as JSON', async () => {
    await cli('stop', '--format=json')
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({ name: 'detected', action: 'stop', completed: true })
  })

  it('rejects an unknown format before running the command', async () => {
    await cli('create', 'feature', '--format=yaml')
    expect(process.exitCode).toBe(2)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Unknown format yaml'))
    expect(mocks.createEnvironment).not.toHaveBeenCalled()
  })

  it('documents the format option in command help', async () => {
    await cli('info', '--help')
    expect(stdout).toHaveBeenCalledWith(expect.stringContaining('--format <text|json>'))
  })

  it.each([
    ['-w', 'src', 'ls'],
    ['ls', '--working-dir', 'src'],
    ['ls', '--working-dir=src'],
    ['-wsrc', 'ls'],
  ])('runs in the working directory given by %s', async (...args) => {
    mocks.listEnvironments.mockResolvedValue([])
    await cli(...args)
    expect(mocks.listEnvironments).toHaveBeenCalledWith(resolve('src'))
  })

  it('passes the working directory to docker but leaves Compose arguments alone', async () => {
    await cli('docker', '-w', 'src', 'feature', '--', 'exec', '-w', '/app', 'app', 'sh')
    expect(mocks.composeOperation).toHaveBeenCalledWith('feature', 'docker', ['exec', '-w', '/app', 'app', 'sh'], resolve('src'))
  })

  it('resolves the current worktree from the working directory', async () => {
    await cli('-w', 'src', 'start')
    expect(mocks.resolveEnvironmentName).toHaveBeenCalledWith(undefined, resolve('src'))
  })

  it('rejects a missing working directory before running the command', async () => {
    await cli('-w', 'does-not-exist', 'create', 'feature')
    expect(process.exitCode).toBe(1)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Working directory does-not-exist does not exist'))
    expect(mocks.createEnvironment).not.toHaveBeenCalled()
  })

  it('requires a value for the working directory', async () => {
    await cli('ls', '-w')
    expect(process.exitCode).toBe(2)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('-w needs a directory'))
  })

  it.each([
    ['zsh', 'compdef _wt wt'],
    ['bash', 'complete -F _wt wt'],
  ])('prints the %s completion script', async (shell, registration) => {
    await cli('completion', shell)
    expect(stdout).toHaveBeenCalledWith(expect.stringContaining(registration))
  })

  it('rejects an unknown completion shell', async () => {
    await cli('completion', 'fish')
    expect(process.exitCode).toBe(2)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Usage: wt completion'))
  })

  it('answers completion requests without running a command', async () => {
    await cli('__complete', '--', 'res')
    expect(stdout).toHaveBeenCalledWith(expect.stringMatching(/^values\n.*reset\tRefresh/s))
    expect(mocks.listEnvironments).not.toHaveBeenCalled()
  })

  it('completes environment names from the state files', async () => {
    mocks.listEnvironmentNames.mockResolvedValue([
      { name: 'review', branch: 'topic' },
    ])
    await cli('__complete', '--', 'info', '')
    expect(stdout).toHaveBeenCalledWith('values\nreview\ttopic\n')
  })

  it('completes only running environments for stop and bounds the Docker query', async () => {
    mocks.listEnvironmentNames.mockResolvedValue([
      { name: 'review', branch: 'topic' },
      { name: 'idle', branch: 'main' },
    ])
    mocks.runningEnvironmentNames.mockResolvedValue(new Set(['review']))
    await cli('__complete', '--', 'stop', '')
    expect(stdout).toHaveBeenCalledWith('values\nreview\ttopic\n')
    expect(mocks.runningEnvironmentNames).toHaveBeenCalledWith(process.cwd(), expect.any(Number))
  })

  it('prints nothing when completion fails', async () => {
    mocks.listEnvironmentNames.mockRejectedValue(new Error('not a repository'))
    await cli('__complete', '--', 'info', '')
    expect(stdout).not.toHaveBeenCalled()
    expect(stderr).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(0)
  })

  it('can print its own version', async () => {
    await cli('--version')
    expect(stdout).toHaveBeenCalledWith(expect.stringMatching(/^\d+\.\d+\.\d+\n$/))
  })

  it.each([
    [],
    ['-h'],
    ['help'],
  ])('prints the command overview for %j', async (...args) => {
    await cli(...args)
    const [[output]] = stdout.mock.calls as [[string]]
    expect(output).toMatch(/^Manage isolated Git worktrees with Docker Compose\.\n\nUsage: wt \[-w <dir>\] <command>/)
    expect(output).toMatch(/^ {2}create {5}<name> \[--branch <branch> \| --from <ref>\] +Create an environment$/m)
    expect(output).toContain('-v, --version            Show the version')
  })

  it.each([
    [
      ['help', 'nope'],
      'Unknown command nope',
    ],
    [
      ['nope'],
      'Unknown command nope',
    ],
    [
      ['ls', 'extra'],
      'Usage: wt ls',
    ],
    [
      ['create'],
      'Usage: wt create',
    ],
    [
      ['info', 'a', 'b'],
      'Usage: wt info',
    ],
  ])('rejects the invalid command line %j with a usage error', async (args, message) => {
    await cli(...args)
    expect(process.exitCode).toBe(2)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(message))
    expect(stdout).not.toHaveBeenCalled()
  })

  it('treats an unknown option as a usage error', async () => {
    await cli('create', 'feature', '--bogus')
    expect(process.exitCode).toBe(2)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('--bogus'))
    expect(mocks.createEnvironment).not.toHaveBeenCalled()
  })

  it('reports a declined reset', async () => {
    mocks.resetEnvironment.mockResolvedValue(false)
    await cli('reset', 'topic')
    expect(stdout).toHaveBeenCalledWith('Reset cancelled\n')
    expect(process.exitCode).toBe(0)
  })

  it('answers completion requests without a separator', async () => {
    await cli('__complete', 'res')
    expect(stdout).toHaveBeenCalledWith(expect.stringMatching(/^values\n.*reset\tRefresh/s))
  })

  it('reports a failure that is not an Error', async () => {
    mocks.listEnvironments.mockRejectedValue('docker went away')
    await cli('ls')
    expect(process.exitCode).toBe(1)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('docker went away'))
  })

  it('reports termination instead of the failure it caused', async () => {
    mocks.createEnvironment.mockImplementation(async () => {
      signalHandler('SIGTERM')()
      throw new Error('compose aborted')
    })
    await cli('create', 'feature')
    expect(process.exitCode).toBe(143)
    expect(stderr).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Interrupted by SIGTERM.'))
    expect(stdout).not.toHaveBeenCalled()
  })

  it('removes its signal handlers when it is done', async () => {
    const before = [process.listeners('SIGINT').length, process.listeners('SIGTERM').length]
    await cli('--version')
    expect([process.listeners('SIGINT').length, process.listeners('SIGTERM').length]).toEqual(before)
  })

  it('ignores a closed stdout pipe but not other output errors', async () => {
    await cli('--version')
    const listener = process.stdout.listeners('error').find(candidate => !originalListeners.has(candidate)) as (error: Error) => void
    expect(() => listener(Object.assign(new Error('closed'), { code: 'EPIPE' }))).not.toThrow()
    expect(() => listener(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))).toThrow('disk full')
  })

  describe('with a terminal that can ask for confirmation', () => {
    const confirm = vi.fn<ConfirmationHandler>()
    const request: ConfirmationRequest = {
      title: 'Remove worktree topic?',
      details: [],
      note: '',
      action: 'Remove',
    }

    beforeEach(() => {
      vi.doMock('./ui/show-operation.js', () => ({
        showOperation: async <T>(_label: string, operation: (report: ProgressReporter, confirm?: ConfirmationHandler) => Promise<T>) => operation(() => {}, confirm),
      }))
      mocks.removeEnvironment.mockImplementation(async (_name: string, _cwd: string, _force: boolean, ask: ConfirmationHandler) => ask(request))
    })

    afterEach(() => {
      vi.doUnmock('./ui/show-operation.js')
    })

    it('removes the environment once the answer is yes', async () => {
      confirm.mockResolvedValue(true)
      await cli('rm', 'topic')
      expect(confirm).toHaveBeenCalledExactlyOnceWith(request)
      expect(stdout).toHaveBeenCalledWith('✓ Removed topic\n')
    })

    it('stops waiting for the answer when interrupted', async () => {
      confirm.mockImplementation(async () => {
        setTimeout(signalHandler('SIGINT'), 0)
        return new Promise<boolean>(() => {})
      })
      await cli('rm', 'topic')
      expect(process.exitCode).toBe(130)
      expect(stderr).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Interrupted by SIGINT.'))
      expect(stdout).not.toHaveBeenCalled()
    })
  })
})
