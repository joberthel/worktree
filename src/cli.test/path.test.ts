import type { MockInstance } from 'vitest'
import { resolve } from 'node:path'
import process from 'node:process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cli, codedError, setupCli } from './harness.js'

const mocks = await vi.hoisted(async () => (await import('./harness.js')).commandMocks())

vi.mock('../operations/commands.js', () => mocks)

describe('cLI path, cd and shell-init', () => {
  const io = setupCli(mocks)
  let stdout: MockInstance
  let stderr: MockInstance

  beforeEach(() => {
    ({ stdout, stderr } = io)
    mocks.environmentPath.mockResolvedValue('/worktrees/feature--login')
  })

  it('prints only the path of a named worktree', async () => {
    await cli('path', 'feature/login')
    expect(mocks.environmentPath).toHaveBeenCalledWith('feature/login', process.cwd())
    expect(stdout.mock.calls).toEqual([
      ['/worktrees/feature--login\n'],
    ])
    expect(stderr).not.toHaveBeenCalled()
    expect(mocks.inspectEnvironment).not.toHaveBeenCalled()
  })

  it('prints the path of the worktree that contains the working directory', async () => {
    await cli('path', '-w', 'src')
    expect(mocks.resolveEnvironmentName).toHaveBeenCalledWith(undefined, resolve('src'))
    expect(mocks.environmentPath).toHaveBeenCalledWith('detected', resolve('src'))
  })

  it('prints the name and path as JSON', async () => {
    await cli('path', '--format', 'json')
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({ name: 'detected', path: '/worktrees/feature--login' })
  })

  it('prints a failure as JSON with its code', async () => {
    mocks.resolveEnvironmentName.mockRejectedValueOnce(await codedError('not_in_worktree', 'Current directory is not inside a managed worktree; pass a worktree name.'))
    await cli('path', '--format=json')
    expect(process.exitCode).toBe(1)
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      error: { code: 'not_in_worktree', message: 'Current directory is not inside a managed worktree; pass a worktree name.' },
    })
    expect(mocks.environmentPath).not.toHaveBeenCalled()
  })

  it('rejects a second name before reading the state', async () => {
    await cli('path', 'a', 'b')
    expect(process.exitCode).toBe(2)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Usage: wt path [name]'))
    expect(mocks.environmentPath).not.toHaveBeenCalled()
  })

  it('explains how to load the shell function when wt cd reaches the program', async () => {
    await cli('cd', 'feature/login', '--format', 'json')
    expect(process.exitCode).toBe(2)
    expect(stdout).not.toHaveBeenCalled()
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('eval "$(wt shell-init zsh)" to ~/.zshrc'))
    expect(mocks.resolveEnvironmentName).not.toHaveBeenCalled()
  })

  it('shows the help of wt cd instead of the error', async () => {
    await cli('cd', 'feature/login', '-h')
    expect(process.exitCode).toBe(0)
    expect(stdout).toHaveBeenCalledWith(expect.stringMatching(/^Usage: wt cd \[name\]\n/))
    expect(stderr).not.toHaveBeenCalled()
  })

  it.each(['zsh', 'bash'])('prints the %s shell function', async (shell) => {
    await cli('shell-init', shell)
    const [[script]] = stdout.mock.calls as [[string]]
    expect(script).toContain(`Load it with: eval "$(wt shell-init ${shell})"`)
    expect(script).toContain('\nwt() {\n')
  })

  it.each([
    [[]],
    [
      ['fish'],
    ],
    [
      ['zsh', 'bash'],
    ],
  ])('rejects the shell-init arguments %j', async (args) => {
    await cli('shell-init', ...args)
    expect(process.exitCode).toBe(2)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Usage: wt shell-init <zsh|bash>'))
    expect(stdout).not.toHaveBeenCalled()
  })
})
