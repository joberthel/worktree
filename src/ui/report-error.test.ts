import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { reportError } from './report-error.js'

const previousExitCode = process.exitCode

afterEach(() => {
  process.exitCode = previousExitCode
})

describe('reportError', () => {
  it('sets a failing exit code and returns the error message', () => {
    expect(reportError(new Error('operation failed'))).toBe('operation failed')
    expect(process.exitCode).toBe(1)
  })

  it('formats non-Error values', () => {
    expect(reportError('failure')).toBe('failure')
    expect(process.exitCode).toBe(1)
  })
})
