import type { MockInstance } from 'vitest'
import process from 'node:process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cli, setupCli } from './harness.js'

const mocks = await vi.hoisted(async () => (await import('./harness.js')).commandMocks())

vi.mock('../operations/commands.js', () => mocks)

describe('cLI help as JSON', () => {
  const io = setupCli(mocks)
  let stdout: MockInstance

  beforeEach(() => {
    ({ stdout } = io)
  })

  it.each([
    [
      ['--help', '--format', 'json'],
    ],
    [
      ['help', '--format=json'],
    ],
  ])('describes every command as JSON for %j', async (args) => {
    await cli(...args)
    const help = JSON.parse(stdout.mock.calls[0][0] as string) as { commands: Array<{ name: string, formats: string[] }> }
    expect(help).toMatchObject({
      name: 'wt',
      version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
    })
    expect(help.commands.map(({ name }) => name)).toContain('create')
    expect(help.commands.find(({ name }) => name === 'docker')?.formats).toEqual(['text'])
  })

  it.each([
    [
      ['help', 'rm', '--format', 'json'],
    ],
    [
      ['rm', '--help', '--format=json'],
    ],
  ])('describes one command as JSON for %j', async (args) => {
    await cli(...args)
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      name: 'rm',
      usage: 'wt rm <name> [--force | --dry-run]',
      summary: 'Remove an environment and keep its branch',
      options: [
        {
          name: '--force',
          alias: null,
          value: null,
          description: 'Skip the confirmation',
          repeatable: false,
        },
        {
          name: '--dry-run',
          alias: null,
          value: null,
          description: 'Show what would change, without changing anything',
          repeatable: false,
        },
        {
          name: '--working-dir',
          alias: '-w',
          value: '<dir>',
          description: 'Run as if wt was started in <dir>',
          repeatable: false,
        },
        {
          name: '--format',
          alias: null,
          value: '<text|json>',
          description: 'Output format (default: text, or WT_FORMAT)',
          repeatable: false,
        },
      ],
      formats: ['text', 'json'],
    })
  })

  it('prints the version as JSON', async () => {
    await cli('--version', '--format', 'json')
    expect(JSON.parse(stdout.mock.calls[0][0] as string)).toEqual({
      version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
    })
  })

  it('rejects an unknown format for help', async () => {
    await cli('--help', '--format', 'yaml')
    expect(process.exitCode).toBe(2)
    expect(stdout).not.toHaveBeenCalled()
  })
})
