import { PassThrough } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { render } from 'ink'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Spinner } from './spinner.js'

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval'],
  })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('spinner', () => {
  it('cycles through its frames next to the label and stops when unmounted', async () => {
    const stdin = new PassThrough()
    const stdout = Object.assign(new PassThrough(), { columns: 80 })
    let output = ''
    stdout.on('data', (chunk: unknown) => {
      output = String(chunk)
    })
    const instance = render(<Spinner label="Starting services" />, {
      stdin,
      stdout,
      stderr: stdout,
      exitOnCtrlC: false,
      debug: true,
      patchConsole: false,
    })
    const after = async (milliseconds: number) => {
      await vi.advanceTimersByTimeAsync(milliseconds)
      await setImmediate()
      return output
    }

    expect(await after(0)).toContain('⠋ Starting services')
    expect(await after(80)).toContain('⠙ Starting services')
    expect(await after(8 * 80)).toContain('⠏ Starting services')
    expect(await after(80)).toContain('⠋ Starting services')

    instance.unmount()
    stdin.end()
    stdout.end()
    expect(vi.getTimerCount()).toBe(0)
  })
})
