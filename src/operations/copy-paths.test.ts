import { execFile } from 'node:child_process'
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyConfiguredPaths } from './copy-paths.js'

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return {
    ...actual,
    copyFile: vi.fn(actual.copyFile),
    lstat: vi.fn(actual.lstat),
    readdir: vi.fn(actual.readdir),
    rename: vi.fn(actual.rename),
  }
})
const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')

const roots: string[] = []
async function root() {
  const path = await mkdtemp(join(tmpdir(), 'wt-copy-test-'))
  roots.push(path)
  return path
}

afterEach(async () => {
  vi.mocked(copyFile).mockReset()
  vi.mocked(lstat).mockReset()
  vi.mocked(readdir).mockReset()
  vi.mocked(rename).mockReset()
  const { rm } = await import('node:fs/promises')
  await Promise.all(roots.splice(0).map(async path => rm(path, { recursive: true, force: true })))
})

describe('copyConfiguredPaths', () => {
  it('copies files and replaces configured target paths', async () => {
    const source = await root()
    const target = await root()
    await mkdir(join(source, 'data'))
    await mkdir(join(target, 'data'))
    await writeFile(join(source, 'data', '.hidden'), 'source')
    await writeFile(join(target, 'data', 'old'), 'old')
    await copyConfiguredPaths(source, target, ['data'])
    expect(await readFile(join(target, 'data', '.hidden'), 'utf8')).toBe('source')
    await expect(readFile(join(target, 'data', 'old'))).rejects.toThrow()
  })

  it('preserves symlinks without following them', async () => {
    const source = await root()
    const target = await root()
    await writeFile(join(source, 'actual'), 'data')
    await symlink('actual', join(source, 'link'))
    await copyConfiguredPaths(source, target, ['link'])
    const { lstat, readlink } = await import('node:fs/promises')
    expect((await lstat(join(target, 'link'))).isSymbolicLink()).toBe(true)
    expect(await readlink(join(target, 'link'))).toBe('actual')
  })

  it('preserves directory permissions and modification time', async () => {
    const source = await root()
    const target = await root()
    await mkdir(join(source, 'private'))
    await chmod(join(source, 'private'), 0o750)
    const modified = new Date('2020-01-02T03:04:05Z')
    await utimes(join(source, 'private'), modified, modified)
    await copyConfiguredPaths(source, target, ['private'])
    const copied = await stat(join(target, 'private'))
    expect(copied.mode & 0o777).toBe(0o750)
    expect(copied.mtime.toISOString()).toBe(modified.toISOString())
  })

  it('preserves executable file permissions and modification time', async () => {
    const source = await root()
    const target = await root()
    const file = join(source, 'hook.sh')
    await writeFile(file, '#!/bin/sh\nexit 0\n')
    await chmod(file, 0o750)
    const modified = new Date('2021-06-07T08:09:10Z')
    await utimes(file, modified, modified)
    await copyConfiguredPaths(source, target, ['hook.sh'])
    const copied = await stat(join(target, 'hook.sh'))
    expect(copied.mode & 0o777).toBe(0o750)
    expect(copied.mtime.toISOString()).toBe(modified.toISOString())
  })

  it('replaces a target leaf symlink without modifying its external target', async () => {
    const source = await root()
    const target = await root()
    const outside = await root()
    await writeFile(join(source, 'data'), 'safe')
    await writeFile(join(outside, 'sentinel'), 'preserve')
    await symlink(outside, join(target, 'data'))
    await copyConfiguredPaths(source, target, ['data'])
    expect(await readFile(join(outside, 'sentinel'), 'utf8')).toBe('preserve')
    expect(await readFile(join(target, 'data'), 'utf8')).toBe('safe')
  })

  it('refuses to traverse a symlinked parent path', async () => {
    const source = await root()
    const target = await root()
    const outside = await root()
    await mkdir(join(source, 'nested'))
    await writeFile(join(source, 'nested', 'payload'), 'unsafe')
    await writeFile(join(outside, 'sentinel'), 'preserve')
    await symlink(outside, join(target, 'nested'))
    await expect(copyConfiguredPaths(source, target, ['nested/payload'])).rejects.toThrow(/symlink in configured target path/)
    expect(await readFile(join(outside, 'sentinel'), 'utf8')).toBe('preserve')
    await expect(readFile(join(outside, 'payload'))).rejects.toThrow()
  })

  it('skips a FIFO without opening it or replacing an existing target file', async () => {
    const source = await root()
    const target = await root()
    await promisify(execFile)('mkfifo', [
      join(source, 'pipe'),
    ])
    await writeFile(join(target, 'pipe'), 'preserve')
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      await copyConfiguredPaths(source, target, ['pipe'])
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Skipping special file'))
      expect(await readFile(join(target, 'pipe'), 'utf8')).toBe('preserve')
    }
    finally {
      stderr.mockRestore()
    }
  })

  it('rejects relative paths that escape either worktree root', async () => {
    const source = await root()
    const target = await root()
    await expect(copyConfiguredPaths(source, target, ['../outside'])).rejects.toThrow('Path escapes worktree')
  })

  it('refuses to follow a source symlink ancestor outside the source root', async () => {
    const source = await root()
    const target = await root()
    const outside = await root()
    await mkdir(join(outside, 'nested'))
    await writeFile(join(outside, 'nested', 'payload'), 'external')
    await symlink(outside, join(source, 'linked'))
    await expect(copyConfiguredPaths(source, target, ['linked/nested/payload'])).rejects.toThrow(/symlink in configured target path/)
    await expect(readFile(join(target, 'linked', 'nested', 'payload'))).rejects.toThrow()
  })
})

function errno(code: string, path?: string) {
  return Object.assign(new Error(`${code}: ${path}`), { code, path })
}

async function prepareCopy() {
  const source = await root()
  const target = await root()
  await mkdir(join(source, 'data'))
  await writeFile(join(source, 'data', 'new'), 'new')
  await mkdir(join(target, 'data'))
  await writeFile(join(target, 'data', 'old'), 'old')
  return { source, target }
}

async function leftovers(target: string) {
  return (await actual.readdir(target)).filter(entry => entry.startsWith('.wt-copy-'))
}

describe('when the file system fails during a copy', () => {
  it('keeps the target when it cannot be moved aside', async () => {
    const { source, target } = await prepareCopy()
    vi.mocked(rename).mockRejectedValueOnce(errno('EACCES', join(target, 'data')))
    await expect(copyConfiguredPaths(source, target, ['data'])).rejects.toThrow('EACCES')
    expect(await readFile(join(target, 'data', 'old'), 'utf8')).toBe('old')
    expect(await leftovers(target)).toEqual([])
  })

  it('restores the previous target when the copy cannot be moved into place', async () => {
    const { source, target } = await prepareCopy()
    vi.mocked(rename).mockImplementationOnce(actual.rename).mockRejectedValueOnce(errno('EXDEV'))
    await expect(copyConfiguredPaths(source, target, ['data'])).rejects.toThrow('EXDEV')
    expect(await actual.readdir(join(target, 'data'))).toEqual(['old'])
    expect(await leftovers(target)).toEqual([])
  })

  it('fails without a backup when a new target cannot be moved into place', async () => {
    const { source, target } = await prepareCopy()
    vi.mocked(rename).mockImplementationOnce(actual.rename).mockRejectedValueOnce(errno('EXDEV'))
    await expect(copyConfiguredPaths(source, target, ['data/new'])).rejects.toThrow('EXDEV')
    expect(rename).toHaveBeenCalledTimes(2)
    await expect(readFile(join(target, 'data', 'new'))).rejects.toThrow()
    expect(await leftovers(join(target, 'data'))).toEqual([])
  })

  it('keeps the backup when the previous target cannot be restored', async () => {
    const { source, target } = await prepareCopy()
    vi.mocked(rename)
      .mockImplementationOnce(actual.rename)
      .mockRejectedValueOnce(errno('EXDEV'))
      .mockRejectedValueOnce(errno('EIO'))
    await expect(copyConfiguredPaths(source, target, ['data'])).rejects.toThrow('EIO')
    const [temporary] = await leftovers(target)
    expect(await readFile(join(target, temporary, 'previous', 'old'), 'utf8')).toBe('old')
  })

  it('skips directory entries that disappear while the directory is copied', async () => {
    const { source, target } = await prepareCopy()
    await writeFile(join(source, 'data', 'copied'), 'kept')
    await writeFile(join(source, 'data', 'unlinked'), 'gone')
    vi.mocked(readdir).mockImplementationOnce(async () => [
      'copied',
      'listed-only',
      'new',
      'unlinked',
    ] as never)
    vi.mocked(copyFile).mockImplementation(async (from, to, mode) => {
      if (from === join(source, 'data', 'unlinked'))
        throw errno('ENOENT', from)
      return actual.copyFile(from, to, mode)
    })
    await copyConfiguredPaths(source, target, ['data'])
    expect((await actual.readdir(join(target, 'data'))).sort()).toEqual(['copied', 'new'])
  })

  it('fails when a directory entry cannot be inspected', async () => {
    const { source, target } = await prepareCopy()
    vi.mocked(lstat).mockImplementation(async (path, options) => {
      if (path === join(source, 'data', 'new'))
        throw errno('EACCES', path)
      return actual.lstat(path, options)
    })
    await expect(copyConfiguredPaths(source, target, ['data'])).rejects.toThrow('EACCES')
    expect(await actual.readdir(join(target, 'data'))).toEqual(['old'])
  })

  it('fails when a missing path is not the copied entry itself', async () => {
    const { source, target } = await prepareCopy()
    vi.mocked(copyFile).mockRejectedValueOnce(errno('ENOENT', join(target, 'gone')))
    await expect(copyConfiguredPaths(source, target, ['data'])).rejects.toThrow('ENOENT')
    expect(await actual.readdir(join(target, 'data'))).toEqual(['old'])
  })
})
