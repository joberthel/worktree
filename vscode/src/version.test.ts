import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isAtLeast, minimumWtVersion } from './version.js'

describe('isAtLeast', () => {
  it.each([
    ['1.4.0', '1.4.0', true],
    ['1.5.0', '1.4.0', true],
    ['2.0.0', '1.9.9', true],
    ['1.10.0', '1.9.0', true],
    ['1.3.9', '1.4.0', false],
    ['0.9.0', '1.0.0', false],
    ['1.4', '1.4.0', true],
    ['1.4.0', '1.4', true],
    ['1.4.0-beta.1', '1.4.0', true],
    ['next', '1.4.0', false],
  ])('compares %s with the minimum %s', (version, minimum, expected) => {
    expect(isAtLeast(version, minimum)).toBe(expected)
  })
})

describe('minimumWtVersion', () => {
  it('matches the version the welcome message asks for', () => {
    const manifest = readFileSync(join(__dirname, '..', 'package.json'), 'utf8')
    expect(manifest).toContain(`This extension needs wt ${minimumWtVersion} or newer.`)
  })
})
