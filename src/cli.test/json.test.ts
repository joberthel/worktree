import type { MockInstance } from 'vitest'
import process from 'node:process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cli, cliAgain, codedError, setupCli } from './harness.js'

const mocks = await vi.hoisted(async () => (await import('./harness.js')).commandMocks())

vi.mock('../operations/commands.js', () => mocks)

describe('cLI JSON output', () => {
  const io = setupCli(mocks)
  let stdout: MockInstance
  let stderr: MockInstance

  beforeEach(() => {
    ({ stdout, stderr } = io)
  })

  it('prints the created environment like wt info as JSON', async () => {
    mocks.createEnvironment.mockResolvedValue({ path: '/feature', projectName: 'test' })
    mocks.inspectEnvironment.mockResolvedValue({
      name: 'feature',
      branch: 'feature',
      status: 'ready',
      path: '/feature',
      projectName: 'test',
      containers: [
        {
          name: 'test-app-1',
          service: 'app',
          number: 1,
          oneOff: false,
          state: 'running',
          status: 'Up 1 second',
          domains: [],
          ports: [
            {
              hostIp: '0.0.0.0',
              hostPort: 55000,
              containerPort: 80,
              protocol: 'tcp',
            },
          ],
        },
      ],
      volumes: {},
    })
    await cli('create', 'feature', '--format=json')
    expect(mocks.inspectEnvironment).toHaveBeenCalledWith('feature', process.cwd())
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      name: 'feature',
      action: 'create',
      completed: true,
      branch: 'feature',
      path: '/feature',
      status: 'ready',
      step: null,
      startedAt: null,
      projectName: 'test',
      error: null,
      host: null,
      nested: null,
      containers: [
        {
          name: 'test-app-1',
          service: 'app',
          number: 1,
          oneOff: false,
          state: 'running',
          status: 'Up 1 second',
          hostname: null,
          urls: [],
          ports: [
            {
              hostIp: '0.0.0.0',
              hostPort: 55000,
              containerPort: 80,
              protocol: 'tcp',
              address: 'localhost:55000',
            },
          ],
        },
      ],
      volumes: {},
    })
  })

  it('still reports a created environment that cannot be inspected', async () => {
    mocks.createEnvironment.mockResolvedValue({ path: '/feature', projectName: 'test' })
    mocks.inspectEnvironment.mockRejectedValue(new Error('docker went away'))
    await cli('create', 'feature', '--format=json')
    expect(process.exitCode).toBe(0)
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      name: 'feature',
      action: 'create',
      completed: true,
      path: '/feature',
      projectName: 'test',
    })
  })

  it('does not inspect a created environment for text output', async () => {
    mocks.createEnvironment.mockResolvedValue({ path: '/feature', projectName: 'test' })
    await cli('create', 'feature')
    expect(mocks.inspectEnvironment).not.toHaveBeenCalled()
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
        step: null,
        startedAt: null,
        dockerStatus: 'running',
        projectName: 'wt-a',
        url: null,
        host: null,
        nested: null,
      },
    ])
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
    mocks.inspectEnvironment.mockRejectedValue(new Error('docker went away'))
    await cli('stop', '--format=json')
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({ name: 'detected', action: 'stop', completed: true })
  })

  it('reports the nested worktree of a host environment after a Compose action', async () => {
    const nested = {
      repository: '/shop/custom/plugins/demo',
      gitCommonDir: '/shop/custom/plugins/demo/.git',
      name: 'topic',
      path: '/worktrees/demo--topic/custom/plugins/demo',
    }
    mocks.inspectEnvironment.mockResolvedValue({
      name: 'demo/topic',
      branch: '',
      path: '/worktrees/demo--topic',
      projectName: 'wt-demo--topic',
      nested,
      containers: [],
      volumes: {},
    })
    await cli('start', 'demo/topic', '--format=json')
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toMatchObject({
      name: 'demo/topic',
      action: 'start',
      completed: true,
      host: null,
      nested,
    })
    await cliAgain('stop', 'demo/topic', '--format=json')
    expect(JSON.parse(stdout.mock.calls[1][0] as string)).toMatchObject({ action: 'stop', nested })
  })

  it('takes the format from WT_FORMAT unless --format is given', async () => {
    vi.stubEnv('WT_FORMAT', 'json')
    try {
      mocks.listEnvironments.mockResolvedValue([])
      await cli('ls')
      expect(stdout).toHaveBeenLastCalledWith('[]\n')
      await cliAgain('ls', '--format', 'text')
      expect(stdout).toHaveBeenLastCalledWith(expect.stringContaining('No managed worktrees'))
    }
    finally { vi.unstubAllEnvs() }
  })

  it('rejects an unknown WT_FORMAT', async () => {
    vi.stubEnv('WT_FORMAT', 'yaml')
    try {
      await cli('ls')
      expect(process.exitCode).toBe(2)
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Unknown format yaml'))
      expect(mocks.listEnvironments).not.toHaveBeenCalled()
    }
    finally { vi.unstubAllEnvs() }
  })

  it('prints the main checkout without resolving a worktree', async () => {
    mocks.inspectMainCheckout.mockResolvedValue({
      path: '/shop',
      projectDirectory: '/shop',
      configFiles: [],
      dockerStatus: 'missing',
      containers: [],
    })
    await cli('info', '--main', '--format=json')
    expect(mocks.inspectMainCheckout).toHaveBeenCalledWith(process.cwd())
    expect(mocks.resolveEnvironmentName).not.toHaveBeenCalled()
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      path: '/shop',
      branch: null,
      projectDirectory: '/shop',
      projectName: null,
      configFiles: [],
      dockerStatus: 'missing',
      error: null,
      containers: [],
    })
    await cliAgain('info', '--main')
    expect(stdout).toHaveBeenLastCalledWith(expect.stringContaining('No Compose project runs in /shop yet.'))
  })

  it('prints a failure as JSON with its code when JSON is asked for', async () => {
    mocks.resolveEnvironmentName.mockRejectedValueOnce(await codedError('not_found', 'No managed worktree named nope.'))
    await cli('info', 'nope', '--format', 'json')
    expect(process.exitCode).toBe(1)
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      error: { code: 'not_found', message: 'No managed worktree named nope.' },
    })
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('No managed worktree named nope.'))
  })

  it.each([
    [
      ['info', 'a', 'b', '--format=json'],
      'usage',
    ],
    [
      ['info', 'a', '--main', '--format=json'],
      'usage',
    ],
    [
      [
        'create',
        'feature',
        '--bogus',
        '--format=json',
      ],
      'usage',
    ],
    [
      ['nope', '--format=json'],
      'usage',
    ],
  ])('prints the usage error of %j as JSON', async (args, code) => {
    await cli(...args)
    expect(process.exitCode).toBe(2)
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      error: {
        code,
        message: expect.any(String),
      },
    })
  })

  it('codes an unexpected failure as error', async () => {
    mocks.listEnvironments.mockRejectedValue(new Error('boom'))
    await cli('ls', '--format=json')
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      error: { code: 'error', message: 'boom' },
    })
  })

  it('prints errors of docker as text even when WT_FORMAT asks for JSON', async () => {
    vi.stubEnv('WT_FORMAT', 'json')
    try {
      mocks.resolveEnvironmentName.mockRejectedValueOnce(await codedError('not_found', 'No managed worktree named nope.'))
      await cli('docker', 'nope', '--', 'ps')
      expect(process.exitCode).toBe(1)
      expect(stdout).not.toHaveBeenCalled()
    }
    finally { vi.unstubAllEnvs() }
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
})
