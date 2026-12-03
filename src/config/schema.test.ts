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
      volumes: { pause_source: false },
      hooks: {},
    })
  })

  it('pauses the source containers during volume copies only when asked', () => {
    expect(parseConfig({
      volumes: { pause_source: true },
    }).volumes).toEqual({ pause_source: true })
    expect(parseConfig({ volumes: {} }).volumes).toEqual({ pause_source: false })
    expect(() => parseConfig({
      volumes: { pause_source: 'yes' },
    })).toThrow(/pause_source/)
    expect(() => parseConfig({
      volumes: { pause: true },
    })).toThrow(/pause/)
  })

  it('rejects unknown keys and unsafe paths', () => {
    expect(() => parseConfig({ surprise: true })).toThrow()
    expect(() => parseConfig({
      hooks: { before_create: 'scripts/before.sh' },
    })).toThrow()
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
      hooks: {
        worktree: { before_create: './scripts/before.sh' },
      },
    })).toEqual({
      worktrees: { directory: '../worktrees' },
      copy: ['vendor', 'public/uploads'],
      volumes: { pause_source: false },
      hooks: {
        worktree: { before_create: 'scripts/before.sh' },
      },
    })
    expect(() => parseConfig({
      copy: ['vendor', './vendor'],
    })).toThrow(/overlapping/)
  })

  it('accepts inline scripts for startup hooks', () => {
    const script = 'set -eu\nprintf "ready\\n"'
    expect(parseConfig({
      hooks: {
        worktree: {
          before_create: { script },
          after_create: { script: 'echo done' },
        },
      },
    }).hooks).toEqual({
      worktree: {
        before_create: { script },
        after_create: { script: 'echo done' },
      },
    })
    expect(() => parseConfig({
      hooks: {
        worktree: {
          before_create: { script: '  ' },
        },
      },
    })).toThrow(/must not be empty/)
    expect(() => parseConfig({
      hooks: {
        worktree: {
          after_create: { command: 'echo done' },
        },
      },
    })).toThrow()
  })

  it('accepts source checkout hooks alongside worktree hooks', () => {
    expect(parseConfig({
      hooks: {
        worktree: {
          before_create: 'scripts/before.sh',
        },
        source: {
          before_create: './scripts/source-before.sh',
          after_create: { script: 'echo registered' },
        },
      },
    }).hooks).toEqual({
      worktree: {
        before_create: 'scripts/before.sh',
      },
      source: {
        before_create: 'scripts/source-before.sh',
        after_create: { script: 'echo registered' },
      },
    })
    expect(() => parseConfig({
      hooks: {
        source: { before_stop: 'scripts/stop.sh' },
      },
    })).toThrow()
    expect(() => parseConfig({
      hooks: {
        source: { before_create: '../outside.sh' },
      },
    })).toThrow()
  })

  it('loads YAML configuration from .wt.yml', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-config-'))
    try {
      await writeFile(join(root, '.wt.yml'), 'worktrees:\n  directory: ../trees\ncopy:\n  - vendor\nhooks:\n  worktree:\n    before_create: scripts/setup.sh\n')
      expect(await loadConfig(root)).toEqual({
        worktrees: { directory: '../trees' },
        copy: ['vendor'],
        volumes: { pause_source: false },
        hooks: {
          worktree: { before_create: 'scripts/setup.sh' },
        },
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
        volumes: { pause_source: false },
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

  it('accepts empty documents and sections and normalizes trailing slashes', () => {
    expect(parseConfig(null)).toEqual(parseConfig({}))
    expect(parseConfig({
      worktrees: null,
      copy: null,
      volumes: null,
      hooks: null,
    })).toEqual(parseConfig({}))
    expect(parseConfig({
      copy: ['folder/'],
    }).copy).toEqual(['folder'])
    expect(parseConfig({
      hooks: { source: null },
    }).hooks.source).toBeUndefined()
  })

  it('rejects Git metadata, tilde paths and overlaps hidden by other entries', () => {
    expect(() => parseConfig({
      copy: ['a', 'a-other', 'a/nested'],
    })).toThrow('overlapping paths')
    expect(() => parseConfig({
      copy: ['.git/HEAD'],
    })).toThrow()
    expect(() => parseConfig({
      worktrees: { directory: '~/worktrees' },
    })).toThrow()
  })

  it('accepts a host checkout but not alongside the settings of the host checkout', () => {
    expect(parseConfig({
      host: { path: '../host', from: 'main' },
    }).host).toEqual({ path: '../host', from: 'main' })
    expect(() => parseConfig({
      host: { path: '~/host' },
    })).toThrow('use an absolute path or a path relative to this checkout')
    expect(() => parseConfig({
      host: { path: '../host' },
      worktrees: { directory: '../trees' },
    })).toThrow('worktrees: cannot be combined with host; the host checkout\'s .wt.yml sets the worktree directory')
    expect(() => parseConfig({
      host: { path: '../host' },
      volumes: { pause_source: true },
    })).toThrow('volumes: cannot be combined with host; the host checkout\'s .wt.yml sets how volumes are cloned')
  })

  it('includes the config filename and invalid field in errors', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-config-invalid-'))
    try {
      await writeFile(join(root, '.wt.yml'), 'copy:\n  - ../outside\n')
      await expect(loadConfig(root)).rejects.toThrow(/\.wt\.yml:[\s\S]*copy/)
      await writeFile(join(root, '.wt.yml'), 'worktrees: [not-a-map\n')
      await expect(loadConfig(root)).rejects.toThrow(/\.wt\.yml: invalid YAML syntax/)
      await writeFile(join(root, '.wt.yml'), 'worktrees:\n  directory: ../trees\n  extra: true\n')
      await expect(loadConfig(root)).rejects.toThrow(/\.wt\.yml:[\s\S]*extra[\s\S]*worktrees/)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
