import type { MockInstance } from 'vitest'
import type { ConfirmationHandler, ConfirmationRequest } from '../operations/confirmation.js'
import type { ProgressReporter } from '../operations/progress.js'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cli, setupCli, signalHandler } from './harness.js'

const mocks = await vi.hoisted(async () => (await import('./harness.js')).commandMocks())

vi.mock('../operations/commands.js', () => mocks)

describe('cLI confirmation with a terminal', () => {
  const io = setupCli(mocks)
  let stdout: MockInstance
  let stderr: MockInstance

  beforeEach(() => {
    ({ stdout, stderr } = io)
  })

  const confirm = vi.fn<ConfirmationHandler>()
  const request: ConfirmationRequest = {
    title: 'Remove worktree topic?',
    details: [],
    note: '',
    action: 'Remove',
  }

  beforeEach(() => {
    vi.doMock('../ui/show-operation.js', () => ({
      showOperation: async <T>(_label: string, operation: (report: ProgressReporter, confirm?: ConfirmationHandler) => Promise<T>) => operation(() => {}, confirm),
    }))
    mocks.removeEnvironment.mockImplementation(async (_name: string, _cwd: string, _force: boolean, ask: ConfirmationHandler) => ask(request))
  })

  afterEach(() => {
    vi.doUnmock('../ui/show-operation.js')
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
