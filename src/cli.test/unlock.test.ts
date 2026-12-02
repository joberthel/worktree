import type { MockInstance } from 'vitest'
import type { ConfirmationHandler } from '../operations/confirmation.js'
import process from 'node:process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cli, cliAgain, codedError, setupCli } from './harness.js'

const mocks = await vi.hoisted(async () => (await import('./harness.js')).commandMocks())

vi.mock('../operations/commands.js', () => mocks)

describe('cLI unlock', () => {
  const io = setupCli(mocks)
  let stdout: MockInstance
  let stderr: MockInstance

  beforeEach(() => {
    ({ stdout, stderr } = io)
  })

  it('removes the lock of a worktree without resolving it and reports the result', async () => {
    mocks.unlockEnvironment.mockResolvedValue(true)
    await cli('unlock', 'topic', '--force')
    expect(mocks.unlockEnvironment).toHaveBeenCalledExactlyOnceWith('topic', process.cwd(), true, undefined)
    expect(mocks.resolveEnvironmentName).not.toHaveBeenCalled()
    expect(stdout).toHaveBeenCalledWith('✓ Unlocked topic\n')
    await cliAgain('unlock', 'topic', '--force', '--format', 'json')
    expect(JSON.parse(stdout.mock.calls.at(-1)?.[0] as string)).toEqual({ name: 'topic', action: 'unlock', completed: true })
  })

  it('removes the repository lock for --repository', async () => {
    mocks.unlockEnvironment.mockResolvedValue(true)
    await cli('unlock', '--repository', '--force')
    expect(mocks.unlockEnvironment).toHaveBeenCalledWith(undefined, process.cwd(), true, undefined)
    expect(stdout).toHaveBeenCalledWith('✓ Unlocked worktree operations\n')
    await cliAgain('unlock', '--repository', '--force', '--format=json')
    expect(JSON.parse(stdout.mock.calls.at(-1)?.[0] as string)).toEqual({ name: null, action: 'unlock', completed: true })
  })

  it('reports a declined unlock without a failure status', async () => {
    mocks.unlockEnvironment.mockResolvedValue(false)
    await cli('unlock', 'topic')
    expect(stdout).toHaveBeenCalledWith('Unlock cancelled\n')
    expect(process.exitCode).toBe(0)
  })

  it.each([
    ['topic'],
    ['--repository'],
  ])('shows what unlock %s would remove with --dry-run', async (target) => {
    mocks.unlockEnvironment.mockImplementation(async (_name: string | undefined, _cwd: string, _force: boolean, ask: ConfirmationHandler) => ask({
      title: 'Remove the lock of worktree topic?',
      details: [
        { label: 'Lock', value: '/repo/.git/wt/locks/topic.lock' },
      ],
      note: 'Remove a lock only when its command no longer runs.',
      action: 'Remove',
    }))
    await cli('unlock', target, '--dry-run', '--format', 'json')
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      name: target === 'topic'
        ? 'topic'
        : null,
      action: 'unlock',
      completed: false,
      dryRun: true,
      plan: {
        title: 'Remove the lock of worktree topic?',
        details: [
          { label: 'Lock', value: '/repo/.git/wt/locks/topic.lock' },
        ],
        note: 'Remove a lock only when its command no longer runs.',
      },
    })
    await cliAgain('unlock', target, '--dry-run')
    expect(stdout).toHaveBeenLastCalledWith('Remove the lock of worktree topic?\n  Lock  /repo/.git/wt/locks/topic.lock\nRemove a lock only when its command no longer runs.\nDry run: nothing was changed.\n')
  })

  it.each([
    [[]],
    [
      ['topic', '--repository'],
    ],
    [
      ['topic', 'other'],
    ],
  ])('rejects the invalid command line unlock %j', async (args) => {
    await cli('unlock', ...args)
    expect(process.exitCode).toBe(2)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Usage: wt unlock <name> | --repository [--force | --dry-run]'))
    expect(mocks.unlockEnvironment).not.toHaveBeenCalled()
  })

  it('prints a refusal with its code', async () => {
    mocks.unlockEnvironment.mockRejectedValue(await codedError('not_locked', 'Worktree topic is not locked.'))
    await cli('unlock', 'topic', '--force', '--format', 'json')
    expect(process.exitCode).toBe(1)
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      error: { code: 'not_locked', message: 'Worktree topic is not locked.' },
    })
  })

  it('documents --repository in its help', async () => {
    await cli('unlock', '--help')
    expect(stdout).toHaveBeenCalledWith(expect.stringMatching(/^ {2}--repository +Remove the repository lock instead of a worktree lock$/m))
  })
})
