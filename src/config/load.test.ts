import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configPath, loadConfig } from './load.js'

const defaults = {
  worktrees: { directory: '../worktrees' },
  copy: [],
  volumes: { pause_source: false },
  hooks: {},
}

let directory: string
let root: string
let fallback: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'wt-config-load-'))
  root = join(directory, 'root')
  fallback = join(directory, 'fallback')
  await mkdir(root)
  await mkdir(fallback)
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('configPath', () => {
  it('prefers the file in the root over the fallback', async () => {
    await writeFile(join(root, '.wt.yml'), '')
    await writeFile(join(fallback, '.wt.yml'), '')
    expect(await configPath(root, fallback)).toBe(`${root}/.wt.yml`)
  })

  it('falls back when the root has no file', async () => {
    await writeFile(join(fallback, '.wt.yml'), '')
    expect(await configPath(root, fallback)).toBe(`${fallback}/.wt.yml`)
  })

  it('finds nothing when neither directory has a file', async () => {
    expect(await configPath(root, root)).toBeUndefined()
    expect(await configPath(root, fallback)).toBeUndefined()
  })

  it('propagates errors other than a missing file', async () => {
    const file = join(directory, 'file')
    await writeFile(file, '')
    await expect(configPath(file, fallback)).rejects.toMatchObject({ code: 'ENOTDIR' })
  })
})

describe('loadConfig', () => {
  it('reads an explicit path instead of the root', async () => {
    const path = join(fallback, '.wt.yml')
    await writeFile(path, 'copy:\n  - vendor\n')
    await writeFile(join(root, '.wt.yml'), 'copy:\n  - other\n')
    expect((await loadConfig(root, path)).copy).toEqual(['vendor'])
  })

  it('uses defaults without reading a file when the path is null', async () => {
    await writeFile(join(root, '.wt.yml'), 'copy:\n  - vendor\n')
    expect(await loadConfig(root, null)).toEqual(defaults)
  })

  it('rejects an explicit path whose file is gone', async () => {
    const path = join(fallback, '.wt.yml')
    await expect(loadConfig(root, path)).rejects.toThrow(`Configuration file ${path} is missing. Restore it before retrying.`)
  })
})
