import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StateStore } from './store.js'

const directories: string[] = []
async function createStore() {
  const directory = await mkdtemp(join(tmpdir(), 'wt-state-'))
  directories.push(directory)
  return {
    directory,
    store: new StateStore(directory),
  }
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(async directory => rm(directory, { recursive: true, force: true })))
})

describe('stateStore', () => {
  it('persists and lists environment metadata', async () => {
    const { store } = await createStore()
    const state = {
      schemaVersion: 1 as const,
      repositoryId: 'repo-12345678',
      name: 'feature',
      path: '/tmp/feature',
      branch: 'feature',
      sourceWorktreePath: '/tmp/source',
      sourceProject: 'source',
      composeFiles: ['compose.yml'],
      overridePath: '/tmp/wt/feature.yml',
      projectName: 'wt-feature',
      volumes: { data: 'wt-data' },
      status: 'ready' as const,
    }
    await store.save(state)
    await expect(store.get('feature')).resolves.toEqual(state)
    await expect(store.list()).resolves.toEqual([state])
  })

  it('stores slash-separated names in encoded flat filenames', async () => {
    const { directory, store } = await createStore()
    const state = {
      schemaVersion: 1 as const,
      repositoryId: 'repo-12345678',
      name: 'feature/login',
      path: '/tmp/feature--login',
      branch: 'feature/login',
      sourceWorktreePath: '/tmp/source',
      sourceProject: 'source',
      composeFiles: ['compose.yml'],
      overridePath: '/tmp/wt/feature%2Flogin.compose.yml',
      projectName: 'wt-repo-12345678-feature--login',
      volumes: {},
      status: 'ready' as const,
    }
    await store.save(state)
    await expect(store.get('feature/login')).resolves.toEqual(state)
    await expect(store.list()).resolves.toEqual([state])
    await expect(readFile(join(directory, 'wt', 'feature%2Flogin.json'), 'utf8')).resolves.toContain('feature/login')
    await store.remove('feature/login')
    await expect(readFile(join(directory, 'wt', 'feature%2Flogin.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a live lock and recovers a stale PID lock', async () => {
    const { directory, store } = await createStore()
    const release = await store.lock('feature')
    await expect(store.lock('feature')).rejects.toThrow(/locked/)
    await release()
    await writeFile(join(directory, 'wt', 'feature.lock'), '2147483647')
    const releaseRecovered = await store.lock('feature')
    await releaseRecovered()
    await writeFile(join(directory, 'wt', 'feature.lock'), '')
    const releaseMalformed = await store.lock('feature')
    await releaseMalformed()
  })

  it('does not release a lock replaced by another operation', async () => {
    const { directory, store } = await createStore()
    const releaseOld = await store.lock('feature')
    const lockPath = join(directory, 'wt', 'feature.lock')
    await unlink(lockPath)
    const releaseNew = await store.lock('feature')
    await releaseOld()
    expect(await readFile(lockPath, 'utf8')).toMatch(/^\d+:[0-9a-f-]+$/)
    await releaseNew()
  })

  it('releases cleanly if a lock file disappears before cleanup', async () => {
    const { directory, store } = await createStore()
    const release = await store.lock('feature')
    await unlink(join(directory, 'wt', 'feature.lock'))
    await expect(release()).resolves.toBeUndefined()
  })

  it('recovers when a malformed lock disappears while it is being inspected', async () => {
    const { directory } = await createStore()
    const eexist = Object.assign(new Error('exists'), { code: 'EEXIST' })
    const filesystem = {
      open: vi.fn().mockRejectedValueOnce(eexist).mockResolvedValue({
        writeFile: vi.fn(),
        close: vi.fn(),
      }),
      readFile: vi.fn().mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'ENOENT' })).mockResolvedValue('different-token'),
      unlink: vi.fn().mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'ENOENT' })),
    } as unknown as ConstructorParameters<typeof StateStore>[1]
    const store = new StateStore(directory, filesystem)
    const release = await store.lock('feature')
    await release()
    expect(filesystem.open).toHaveBeenCalledTimes(2)
    expect(filesystem.unlink).toHaveBeenCalledOnce()
  })

  it('continues after a stale lock disappears during cleanup', async () => {
    const { directory } = await createStore()
    const eexist = Object.assign(new Error('exists'), { code: 'EEXIST' })
    const stale = Object.assign(new Error('stale'), { code: 'ESRCH' })
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw stale
    })
    const filesystem = {
      open: vi.fn().mockRejectedValueOnce(eexist).mockResolvedValue({
        writeFile: vi.fn(),
        close: vi.fn(),
      }),
      readFile: vi.fn().mockResolvedValueOnce('999999999:stale-token').mockResolvedValue('different-token'),
      unlink: vi.fn().mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'ENOENT' })),
    } as unknown as ConstructorParameters<typeof StateStore>[1]
    try {
      const store = new StateStore(directory, filesystem)
      const release = await store.lock('feature')
      await release()
      expect(kill).toHaveBeenCalledWith(999999999, 0)
      expect(filesystem.open).toHaveBeenCalledTimes(2)
    }
    finally {
      kill.mockRestore()
    }
  })

  it('propagates lock creation errors that are not lock collisions', async () => {
    const { directory } = await createStore()
    const filesystem = {
      open: vi.fn().mockRejectedValue(Object.assign(new Error('permission denied'), { code: 'EACCES' })),
    } as unknown as ConstructorParameters<typeof StateStore>[1]
    const store = new StateStore(directory, filesystem)
    await expect(store.lock('feature')).rejects.toThrow('permission denied')
  })
})
