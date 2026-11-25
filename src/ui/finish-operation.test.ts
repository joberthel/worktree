import process from 'node:process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { finishOperation, runAndExit } from './finish-operation.js'

function fakeApp() {
  return {
    exit: vi.fn(),
    waitUntilRenderFlush: vi.fn().mockResolvedValue(undefined),
  }
}

describe('ink operation completion', () => {
  beforeEach(() => {
    process.exitCode = 0
  })

  it('reports progress, flushes the final state, and prints success', async () => {
    const app = fakeApp()
    const report = vi.fn()
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      await finishOperation(app as never, async (progress) => {
        progress({ label: 'Running worktree.before_create hook (inline script)', status: 'started' })
        progress({ label: 'Running worktree.before_create hook (inline script)', status: 'completed' })
        return 'value'
      }, value => `done ${value}`, 'failed', report)
      expect(report).toHaveBeenCalledTimes(2)
      expect(app.waitUntilRenderFlush).toHaveBeenCalledOnce()
      expect(app.exit).toHaveBeenCalledOnce()
      expect(write).toHaveBeenCalledWith('✓ done value\n')
    }
    finally {
      write.mockRestore()
    }
  })

  it('prints failures to stderr and sets a failing exit code', async () => {
    const app = fakeApp()
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      await finishOperation(app as never, async () => {
        throw new Error('failed')
      }, () => 'unused', 'Info failed', vi.fn())
      expect(process.exitCode).toBe(1)
      expect(write).toHaveBeenCalledWith('✗ Info failed: failed\n')
    }
    finally {
      write.mockRestore()
    }
  })

  it('allows commands to provide a formatted failure result', async () => {
    const app = fakeApp()
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      await finishOperation(app as never, async () => {
        throw new Error('failed')
      }, () => 'unused', error => ({ message: `Could not load: ${String(error)}`, variant: 'warning' }), vi.fn())
      expect(write).toHaveBeenCalledWith('! Could not load: Error: failed\n')
    }
    finally {
      write.mockRestore()
    }
  })

  it('supports plain structured output for lists and details', async () => {
    const app = fakeApp()
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      await finishOperation(app as never, async () => 'ignored', () => ({ message: 'NAME  STATE\nweb   running', variant: 'plain' }), 'failed', vi.fn())
      expect(write).toHaveBeenCalledWith('NAME  STATE\nweb   running\n')
    }
    finally {
      write.mockRestore()
    }
  })

  it('uses the common progress output for direct operations', async () => {
    const app = fakeApp()
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      await runAndExit(app as never, async () => true, value => `result ${value}`, 'failed', vi.fn())
      expect(app.exit).toHaveBeenCalledOnce()
      expect(write).toHaveBeenCalledWith('✓ result true\n')
    }
    finally {
      write.mockRestore()
    }
  })
})
