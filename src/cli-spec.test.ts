import { describe, expect, it } from 'vitest'
import { extractWorkingDir, parseOptions, requestedFormat, UsageError } from './cli-spec.js'

describe('parseOptions', () => {
  it('adds --format to the options of commands that share it', () => {
    expect(parseOptions('rm')).toEqual({
      'force': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'format': { type: 'string' },
    })
  })

  it('accepts --repository for unlock', () => {
    expect(parseOptions('unlock')).toEqual({
      'repository': { type: 'boolean' },
      'force': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'format': { type: 'string' },
    })
  })

  it('lets repeatable options be given several times', () => {
    expect(parseOptions('ls')).toEqual({
      filter: { type: 'string', multiple: true },
      format: { type: 'string' },
    })
  })

  it('leaves out --format for commands that do not share it', () => {
    expect(parseOptions('docker')).toEqual({})
    expect(parseOptions('cd')).toEqual({})
    expect(parseOptions('completion')).toEqual({})
    expect(parseOptions('shell-init')).toEqual({})
  })
})

describe('extractWorkingDir', () => {
  it('keeps everything after the separator', () => {
    expect(extractWorkingDir(['docker', '--', 'exec', '-w', '/app'])).toEqual({
      rest: ['docker', '--', 'exec', '-w', '/app'],
      workingDir: undefined,
    })
  })

  it.each([
    ['--working-dir='],
    ['-w', ''],
  ])('rejects an empty working directory given as %j', (...args) => {
    expect(() => extractWorkingDir([...args, 'ls'])).toThrow(UsageError)
  })
})

describe('requestedFormat', () => {
  it('takes the last --format before a separator', () => {
    expect(requestedFormat([
      'ls',
      '--format',
      'text',
      '--format=json',
      '--',
      '--format',
      'yaml',
    ], {})).toBe('json')
  })

  it('falls back to WT_FORMAT and ignores it when empty', () => {
    expect(requestedFormat(['ls'], { WT_FORMAT: 'json' })).toBe('json')
    expect(requestedFormat(['ls', '--format', 'text'], { WT_FORMAT: 'json' })).toBe('text')
    expect(requestedFormat(['ls'], { WT_FORMAT: '' })).toBeUndefined()
    expect(requestedFormat(['ls'], {})).toBeUndefined()
  })
})
