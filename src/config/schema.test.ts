import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConfig } from './load.js'
import { parseConfig } from './schema.js'

describe('worktree configuration', () => {
  it('provides defaults', () => {
    expect(parseConfig({})).toEqual({
      worktrees: { directory: '../worktrees' },
      copy: [],
      hooks: {},
    })
  })

  it('rejects unknown keys and unsafe paths', () => {
    expect(() => parseConfig({ surprise: true })).toThrow()
    expect(() => parseConfig({
      copy: ['../outside'],
    })).toThrow()
    expect(() => parseConfig({
      copy: ['vendor\\private'],
    })).toThrow()
    expect(() => parseConfig({
      copy: ['public', 'public/assets'],
    })).toThrow(/overlapping/)
    expect(() => parseConfig({
      copy: ['vendor', 'vendor'],
    })).toThrow(/overlapping/)
  })

  it('accepts independent relative paths and hooks', () => {
    expect(parseConfig({
      copy: ['vendor', 'public/uploads'],
      hooks: { before_start: './scripts/before.sh' },
    })).toEqual({
      worktrees: { directory: '../worktrees' },
      copy: ['vendor', 'public/uploads'],
      hooks: { before_start: 'scripts/before.sh' },
    })
    expect(() => parseConfig({
      copy: ['vendor', './vendor'],
    })).toThrow(/overlapping/)
  })

  it('accepts inline scripts for startup hooks', () => {
    const script = 'set -eu\nprintf "ready\\n"'
    expect(parseConfig({
      hooks: {
        before_start: { script },
        after_start: { script: 'echo done' },
      },
    }).hooks).toEqual({
      before_start: { script },
      after_start: { script: 'echo done' },
    })
    expect(() => parseConfig({
      hooks: {
        before_start: { script: '  ' },
      },
    })).toThrow(/must not be empty/)
    expect(() => parseConfig({
      hooks: {
        after_start: { command: 'echo done' },
      },
    })).toThrow()
  })

  it('loads YAML configuration from .wt.yml', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-config-'))
    try {
      await writeFile(join(root, '.wt.yml'), 'worktrees:\n  directory: ../trees\ncopy:\n  - vendor\nhooks:\n  before_start: scripts/setup.sh\n')
      expect(await loadConfig(root)).toEqual({
        worktrees: { directory: '../trees' },
        copy: ['vendor'],
        hooks: { before_start: 'scripts/setup.sh' },
      })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('uses defaults when .wt.yml is absent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-config-defaults-'))
    try {
      await expect(loadConfig(root)).resolves.toEqual({
        worktrees: { directory: '../worktrees' },
        copy: [],
        hooks: {},
      })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('propagates configuration filesystem errors other than a missing file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-config-read-error-'))
    try {
      await mkdir(join(root, '.wt.yml'))
      await expect(loadConfig(root)).rejects.toMatchObject({ code: 'EISDIR' })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('includes the config filename and invalid field in errors', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-config-invalid-'))
    try {
      await writeFile(join(root, '.wt.yml'), 'copy:\n  - ../outside\n')
      await expect(loadConfig(root)).rejects.toThrow(/\.wt\.yml:[\s\S]*copy/)
      await writeFile(join(root, '.wt.yml'), 'worktrees: [not-a-map\n')
      await expect(loadConfig(root)).rejects.toThrow(/\.wt\.yml: invalid YAML syntax/)
      await writeFile(join(root, '.wt.yml'), 'worktrees:\n  directory: ../trees\n  extra: true\n')
      await expect(loadConfig(root)).rejects.toThrow(/\.wt\.yml:[\s\S]*worktrees[\s\S]*extra/)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
