import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { formatStatus } from './format-status.js'

const originalTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')

afterEach(() => {
  if (originalTTY)
    Object.defineProperty(process.stdout, 'isTTY', originalTTY)
  else
    Reflect.deleteProperty(process.stdout, 'isTTY')
  delete process.env.NO_COLOR
})

describe('terminal status formatting', () => {
  it('adds a readable symbol without ANSI colors when output is not a TTY', () => {
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: false })
    expect(formatStatus('Ready', 'success')).toBe('✓ Ready')
    expect(formatStatus('Details', 'plain')).toBe('Details')
  })

  it('uses ANSI colors for TTY output and honors NO_COLOR', () => {
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true })
    expect(formatStatus('Ready', 'success')).toBe('\u001B[32m✓ Ready\u001B[39m')
    process.env.NO_COLOR = '1'
    expect(formatStatus('Failed', 'error')).toBe('✗ Failed')
  })
})
