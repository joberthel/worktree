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

  it('renders a successful result, flushes it, and exits Ink', async () => {
    const app = fakeApp()
    const messages: string[] = []
    await finishOperation(app as never, message => messages.push(message), async () => 'value', value => `done ${value}`, 'failed')
    expect(messages).toEqual(['done value'])
    expect(app.waitUntilRenderFlush).toHaveBeenCalledOnce()
    expect(app.exit).toHaveBeenCalledOnce()
  })

  it('formats operation failures and converts array messages to lines', async () => {
    const app = fakeApp()
    const messages: string[][] = []
    await finishOperation(app as never, message => messages.push(message), async () => {
      throw new Error('failed')
    }, () => [], (error) => {
      process.exitCode = 1
      return [`List failed: ${String(error)}`]
    })
    expect(messages).toEqual([
      ['List failed: Error: failed'],
    ])
    expect(process.exitCode).toBe(1)
  })

  it('uses a string failure label for ordinary commands', async () => {
    const app = fakeApp()
    const messages: string[] = []
    await finishOperation(app as never, message => messages.push(message), async () => {
      throw new Error('failed')
    }, () => 'unused', 'Info failed')
    expect(messages).toEqual(['Info failed: failed'])
  })

  it('prints direct operation results after releasing Ink', async () => {
    const app = fakeApp()
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      await runAndExit(app as never, async () => true, value => `result ${value}`, 'failed')
      expect(app.exit).toHaveBeenCalledOnce()
      expect(write).toHaveBeenCalledWith('result true\n')
    }
    finally {
      write.mockRestore()
    }
  })

  it('sets a failing exit code when direct operations fail', async () => {
    const app = fakeApp()
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      await runAndExit(app as never, async () => {
        throw new Error('failed')
      }, () => 'unused', 'Reset failed')
      expect(process.exitCode).toBe(1)
      expect(write).toHaveBeenCalledWith('Reset failed: failed\n')
    }
    finally {
      write.mockRestore()
    }
  })
})
