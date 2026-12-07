import type { Mock, MockInstance } from 'vitest'
import type { ErrorCode } from '../errors.js'
import process from 'node:process'
import { afterEach, beforeEach, vi } from 'vitest'

/** The operations each test file replaces with `vi.mock('../operations/commands.js', () => mocks)`. */
export interface CommandMocks {
  composeOperation: Mock
  createEnvironment: Mock
  environmentPath: Mock
  inspectEnvironment: Mock
  inspectMainCheckout: Mock
  listEnvironmentNames: Mock
  listEnvironments: Mock
  removeEnvironment: Mock
  resetEnvironment: Mock
  resolveEnvironmentName: Mock
  runningEnvironmentNames: Mock
  unlockEnvironment: Mock
}

export function commandMocks(): CommandMocks {
  return {
    composeOperation: vi.fn(),
    createEnvironment: vi.fn(),
    environmentPath: vi.fn(),
    inspectEnvironment: vi.fn(),
    inspectMainCheckout: vi.fn(),
    listEnvironmentNames: vi.fn(),
    listEnvironments: vi.fn(),
    removeEnvironment: vi.fn(),
    resetEnvironment: vi.fn(),
    resolveEnvironmentName: vi.fn(),
    runningEnvironmentNames: vi.fn(),
    unlockEnvironment: vi.fn(),
  }
}

/** The `process.stdout` error listeners that were there before wt added its own. */
export const originalListeners = new Set(process.stdout.listeners('error'))

/**
 * Registers hooks that load a fresh CLI for each test, record stdout and
 * stderr, and restore the process afterwards. The returned spies are replaced
 * before each test.
 */
export function setupCli(mocks: CommandMocks) {
  const originalArgv = process.argv
  const io = {} as { stdout: MockInstance, stderr: MockInstance }

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    io.stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    io.stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    mocks.resolveEnvironmentName.mockImplementation(async (name?: string) => name ?? 'detected')
    mocks.composeOperation.mockResolvedValue(undefined)
    process.exitCode = 0
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    process.argv = originalArgv
    process.exitCode = 0
    for (const listener of process.stdout.listeners('error')) {
      if (!originalListeners.has(listener))
        process.stdout.off('error', listener)
    }
  })

  return io
}

export async function cli(...args: string[]) {
  process.argv = ['node', 'wt', ...args]
  await import('../cli.js')
}

/** Runs the CLI a second time in the same test. */
export async function cliAgain(...args: string[]) {
  vi.resetModules()
  await cli(...args)
}

/** An error of the module graph the next `cli` call loads, so `instanceof` holds there. */
export async function codedError(code: ErrorCode, message: string) {
  const { WtError } = await import('../errors.js')
  return new WtError(code, message)
}

/** The handler wt installed for `signal`, called directly so the test runner never sees the signal. */
export function signalHandler(signal: 'SIGINT' | 'SIGTERM') {
  return process.listeners(signal).at(-1) as () => void
}
