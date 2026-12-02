import type { CompletionSources } from './completion.js'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { complete, formatCompletion } from './completion.js'

function sources(): CompletionSources {
  return {
    environments: vi.fn(async () => [
      { name: 'feature/login', branch: 'feature/login' },
      { name: 'review', branch: '' },
    ]),
    running: vi.fn(async () => new Set(['review'])),
    branches: vi.fn(async () => ['main', 'origin/topic']),
  }
}

async function valuesFor(...words: string[]) {
  const completion = await complete(words, sources())
  return completion.kind === 'values'
    ? completion.values.map(({ value }) => value)
    : completion.kind
}

describe('complete: commands', () => {
  it('offers the commands with their summaries', async () => {
    const completion = await complete([''], sources())
    expect(completion).toMatchObject({ kind: 'values' })
    const values = completion.kind === 'values'
      ? completion.values
      : []
    expect(values.map(({ value }) => value)).toEqual([
      'create',
      'ls',
      'info',
      'path',
      'cd',
      'start',
      'stop',
      'restart',
      'docker',
      'reset',
      'rm',
      'unlock',
      'completion',
      'shell-init',
    ])
    expect(values[0]).toEqual({ value: 'create', description: 'Create an environment' })
  })

  it('offers global options for a dash before the command', async () => {
    expect(await valuesFor('-')).toEqual(['--working-dir', '--help', '--version'])
  })
})

describe('complete: environments', () => {
  it('offers environment names with their branches', async () => {
    const completion = await complete(['rm', ''], sources())
    expect(completion).toEqual({
      kind: 'values',
      values: [
        { value: 'feature/login', description: 'feature/login' },
        { value: 'review', description: '(detached)' },
      ],
    })
  })

  it.each([
    'info',
    'path',
    'cd',
    'reset',
    'rm',
    'unlock',
  ])('offers all environment names for %s without asking Docker', async (command) => {
    const given = sources()
    const completion = await complete([command, ''], given)
    expect(completion.kind === 'values' && completion.values.map(({ value }) => value)).toEqual(['feature/login', 'review'])
    expect(given.running).not.toHaveBeenCalled()
  })

  it('offers only running environments for stop and restart', async () => {
    expect(await valuesFor('stop', '')).toEqual(['review'])
    expect(await valuesFor('restart', '')).toEqual(['review'])
  })

  it('offers only environments that do not run for start', async () => {
    expect(await valuesFor('start', '')).toEqual(['feature/login'])
  })

  it('offers all environments when Docker cannot tell which run', async () => {
    const given = sources()
    vi.mocked(given.running).mockRejectedValue(new Error('timed out'))
    const completion = await complete(['stop', ''], given)
    expect(completion.kind === 'values' && completion.values.map(({ value }) => value)).toEqual(['feature/login', 'review'])
  })

  it('offers nothing for the new name of create or after the name', async () => {
    expect(await valuesFor('create', '')).toEqual([])
    expect(await valuesFor('info', 'review', '')).toEqual([])
  })
})

describe('complete: options', () => {
  it('offers branches after --branch and --from', async () => {
    expect(await valuesFor('create', 'x', '--branch', '')).toEqual(['main', 'origin/topic'])
    expect(await valuesFor('create', 'x', '--from', 'ma')).toEqual(['main', 'origin/topic'])
  })

  it('offers the formats after --format', async () => {
    expect(await valuesFor('ls', '--format', '')).toEqual(['text', 'json'])
  })

  it('describes the options of a command', async () => {
    const completion = await complete(['ls', '-'], sources())
    expect(completion.kind === 'values' && completion.values[0]).toEqual({
      value: '--filter',
      description: expect.stringContaining('name=, branch= or state=') as string,
    })
  })

  it('offers states, names and branches after --filter', async () => {
    expect(await valuesFor('ls', '--filter', '')).toEqual([
      'state=running',
      'state=stopped',
      'state=finished',
      'state=missing',
      'state=creating',
      'state=resetting',
      'state=removing',
      'state=failed',
      'name=feature/login',
      'name=review',
      'branch=feature/login',
    ])
    expect(await valuesFor('ls', '--filter', 'state=running', '')).toEqual([])
  })

  it('offers the options of a command', async () => {
    expect(await valuesFor('create', '-')).toEqual([
      '--branch',
      '--from',
      '--format',
      '--working-dir',
      '--help',
    ])
    expect(await valuesFor('rm', 'x', '--')).toEqual([
      '--force',
      '--dry-run',
      '--format',
      '--working-dir',
      '--help',
    ])
    expect(await valuesFor('docker', '-')).toEqual(['--working-dir', '--help'])
    expect(await valuesFor('path', '-')).toEqual(['--format', '--working-dir', '--help'])
    expect(await valuesFor('cd', '-')).toEqual(['--working-dir', '--help'])
    expect(await valuesFor('unlock', '-')).toEqual([
      '--repository',
      '--force',
      '--dry-run',
      '--format',
      '--working-dir',
      '--help',
    ])
  })

  it.each([
    'completion',
    'shell-init',
  ])('offers only help as an option of %s, which ignores the working directory', async (command) => {
    expect(await valuesFor(command, '-')).toEqual(['--help'])
  })

  it('does not count option values as the environment name', async () => {
    expect(await valuesFor('info', '--format', 'json', '')).toEqual(['feature/login', 'review'])
  })
})

describe('complete: docker, working directory and help', () => {
  it('offers the separator for docker and nothing after it', async () => {
    expect(await valuesFor('docker', '')).toEqual(['feature/login', 'review', '--'])
    expect(await valuesFor('docker', 'review', '')).toEqual(['--'])
    expect(await valuesFor('docker', 'review', '--', '')).toEqual([])
  })

  it('completes directories after the working directory option', async () => {
    expect(await valuesFor('-w', '')).toBe('directories')
    expect(await valuesFor('info', '--working-dir', 'sr')).toBe('directories')
  })

  it('reads environments from the working directory', async () => {
    const given = sources()
    await complete(['-w', 'src', 'info', ''], given)
    expect(given.environments).toHaveBeenCalledWith(resolve('src'))
  })

  it('offers commands after help and the shells after completion and shell-init', async () => {
    expect(await valuesFor('help', 'r')).toContain('reset')
    expect(await valuesFor('help', 'reset', '')).toEqual([])
    expect(await valuesFor('completion', '')).toEqual(['zsh', 'bash'])
    expect(await valuesFor('shell-init', '')).toEqual(['zsh', 'bash'])
    expect(await valuesFor('shell-init', 'zsh', '')).toEqual([])
  })

  it('offers nothing for an unknown command', async () => {
    expect(await valuesFor('nope', '')).toEqual([])
  })

  it('offers the commands when there are no words at all', async () => {
    expect(await valuesFor()).toContain('create')
  })

  it('offers nothing after an empty working directory', async () => {
    const given = sources()
    expect(await complete(['--working-dir=', 'info', ''], given)).toEqual({ kind: 'values', values: [] })
    expect(given.environments).not.toHaveBeenCalled()
  })
})

describe('formatCompletion', () => {
  it('prints the kind and then one value and description per line', () => {
    expect(formatCompletion({
      kind: 'values',
      values: [
        { value: 'a', description: 'first' },
        { value: 'b', description: '' },
      ],
    })).toBe('values\na\tfirst\nb\t\n')
    expect(formatCompletion({ kind: 'directories' })).toBe('directories\n')
  })
})
