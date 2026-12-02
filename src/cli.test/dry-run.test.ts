import type { MockInstance } from 'vitest'
import type { ConfirmationHandler, ConfirmationRequest } from '../operations/confirmation.js'
import process from 'node:process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cli, cliAgain, setupCli } from './harness.js'

const mocks = await vi.hoisted(async () => (await import('./harness.js')).commandMocks())

vi.mock('../operations/commands.js', () => mocks)

describe('cLI dry run', () => {
  const io = setupCli(mocks)
  let stdout: MockInstance

  beforeEach(() => {
    ({ stdout } = io)
  })

  it.each([
    ['rm', 'Remove', mocks.removeEnvironment],
    ['reset', 'Reset', mocks.resetEnvironment],
  ])('shows what %s would change with --dry-run, without a terminal', async (action, verb, operation) => {
    const request: ConfirmationRequest = {
      title: `${verb} worktree topic?`,
      details: [
        { label: 'Directory', value: '/topic' },
      ],
      note: 'Data will be lost.',
      action: verb,
    }
    operation.mockImplementation(async (_name: string, _cwd: string, _force: boolean, ask: ConfirmationHandler) => ask(request))
    await cli(action, 'topic', '--dry-run', '--format', 'json')
    expect(operation).toHaveBeenCalledWith('topic', process.cwd(), false, expect.any(Function), expect.any(Function))
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      name: 'topic',
      action,
      completed: false,
      dryRun: true,
      plan: {
        title: `${verb} worktree topic?`,
        details: [
          { label: 'Directory', value: '/topic' },
        ],
        note: 'Data will be lost.',
      },
    })
    await cliAgain(action, 'topic', '--dry-run')
    expect(stdout).toHaveBeenLastCalledWith(`${verb} worktree topic?\n  Directory  /topic\nData will be lost.\nDry run: nothing was changed.\n`)
  })

  it('rejects --force together with --dry-run', async () => {
    await cli('rm', 'topic', '--force', '--dry-run')
    expect(process.exitCode).toBe(2)
    expect(mocks.removeEnvironment).not.toHaveBeenCalled()
  })

  it('fails a dry run whose operation never asks', async () => {
    mocks.removeEnvironment.mockResolvedValue(true)
    await cli('rm', 'topic', '--dry-run')
    expect(process.exitCode).toBe(1)
  })
})
