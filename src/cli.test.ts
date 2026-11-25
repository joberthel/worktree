import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  composeOperation: vi.fn(),
  resolveEnvironmentName: vi.fn(),
}))
vi.mock('pastel', () => ({ default: class { run = mocks.run } }))
vi.mock('./operations/manage.js', () => ({ composeOperation: mocks.composeOperation, resolveEnvironmentName: mocks.resolveEnvironmentName }))

describe('cLI entrypoint', () => {
  const originalArgv = process.argv

  beforeEach(() => {
    vi.resetModules()
    mocks.run.mockReset()
    mocks.composeOperation.mockReset()
    mocks.resolveEnvironmentName.mockReset()
    mocks.resolveEnvironmentName.mockImplementation(async (name?: string) => name ?? 'detected')
    process.exitCode = 0
  })

  it('delegates non-docker commands to Pastel', async () => {
    process.argv = ['node', 'wt', '--help']
    await import('./cli.js')
    expect(mocks.run).toHaveBeenCalledOnce()
  })

  it('forwards compose arguments after the separator without starting Ink', async () => {
    process.argv = [
      'node',
      'wt',
      'docker',
      'feature',
      '--',
      'exec',
      'app',
      'sh',
    ]
    await import('./cli.js')
    expect(mocks.composeOperation).toHaveBeenCalledWith('feature', 'docker', ['exec', 'app', 'sh'], process.cwd())
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('uses the current worktree when no name is given before the separator', async () => {
    process.argv = [
      'node',
      'wt',
      'docker',
      '--',
      'ps',
    ]
    await import('./cli.js')
    expect(mocks.resolveEnvironmentName).toHaveBeenCalledWith(undefined, process.cwd())
    expect(mocks.composeOperation).toHaveBeenCalledWith('detected', 'docker', ['ps'], process.cwd())
  })

  it('passes an explicit worktree name through without detection', async () => {
    process.argv = [
      'node',
      'wt',
      'docker',
      'feature',
      '--',
      'ps',
    ]
    await import('./cli.js')
    expect(mocks.resolveEnvironmentName).toHaveBeenCalledWith('feature', process.cwd())
  })

  it('reports invalid separator placement and operation failures with nonzero exit codes', async () => {
    process.argv = [
      'node',
      'wt',
      'docker',
      'feature',
      'ps',
    ]
    await import('./cli.js')
    expect(process.exitCode).toBe(2)

    vi.resetModules()
    process.exitCode = 0
    process.argv = [
      'node',
      'wt',
      'docker',
      'feature',
      '--',
      'ps',
    ]
    mocks.composeOperation.mockRejectedValueOnce(new Error('compose failed'))
    await import('./cli.js')
    expect(process.exitCode).toBe(1)

    vi.resetModules()
    process.exitCode = 0
    mocks.composeOperation.mockRejectedValueOnce('compose failed')
    await import('./cli.js')
    expect(process.exitCode).toBe(1)
  })

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = 0
  })
})
