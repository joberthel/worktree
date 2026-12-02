import { describe, expect, it } from 'vitest'
import { extractWorkingDir, parseOptions, UsageError } from './cli-spec.js'

describe('parseOptions', () => {
  it('adds --format to the options of commands that share it', () => {
    expect(parseOptions('rm')).toEqual({
      force: { type: 'boolean' },
      format: { type: 'string' },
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
    expect(parseOptions('completion')).toEqual({})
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
