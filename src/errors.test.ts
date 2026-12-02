import { describe, expect, it } from 'vitest'
import { errorCode, UsageError, WtError } from './errors.js'

describe('error codes', () => {
  it('reads the code of a wt error', () => {
    expect(errorCode(new WtError('locked', 'busy'))).toBe('locked')
    expect(errorCode(new UsageError('bad'))).toBe('usage')
  })

  it('treats an argument parsing error as a usage error', () => {
    expect(errorCode(Object.assign(new TypeError('Unknown option'), { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' }))).toBe('usage')
  })

  it.each([
    new Error('boom'),
    'not an error',
    undefined,
  ])('codes anything else as error: %j', (value) => {
    expect(errorCode(value)).toBe('error')
  })
})
