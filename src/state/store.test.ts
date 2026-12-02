import type { EnvironmentState } from './store.js'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttachedStore, StateStore } from './store.js'

const example: EnvironmentState = {
  schemaVersion: 1,
  repositoryId: 'test',
  name: 'feature/login',
  path: '/worktrees/feature--login',
  branch: 'feature/login',
  sourceProject: 'test',
  sourceWorktreePath: '/main',
  composeFiles: ['/main/compose.yml'],
  overridePath: '/main/.git/wt/feature%2Flogin.compose.yml',
  projectName: 'wt-test-feature--login',
  volumes: { db: 'clone' },
  status: 'ready',
}

let root: string
let store: StateStore

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wt-state-'))
  store = new StateStore(root)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe('worktree state', () => {
  it('lists without initializing an empty store', async () => {
    expect(await store.list()).toEqual([])
    expect(await readdir(root)).toEqual([])
  })

  it('replaces the state atomically and removes it by its original name', async () => {
    await store.save(example)
    const path = join(store.directory, 'feature%2Flogin.json')
    const states = await Promise.all([
      store.save({ ...example, status: 'resetting' }),
      readFile(path, 'utf8').then(contents => JSON.parse(contents) as EnvironmentState),
    ])
    expect(['ready', 'resetting']).toContain(states[1].status)
    expect(await store.get(example.name)).toEqual({ ...example, status: 'resetting' })
    expect(await readdir(store.directory)).toEqual(['feature%2Flogin.json'])
    await store.remove(example.name)
    await expect(store.get(example.name)).rejects.toMatchObject({
      code: 'not_found',
      message: expect.stringContaining('No managed worktree named feature/login'),
    })
  })

  it('skips and reports corrupt, incompatible, and misnamed records', async () => {
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    await store.save(example)
    await writeFile(join(store.directory, 'corrupt.json'), '{')
    await writeFile(join(store.directory, 'old.json'), JSON.stringify({ ...example, schemaVersion: 2 }))
    await writeFile(join(store.directory, 'other.json'), JSON.stringify(example))
    expect(await store.list()).toEqual([example])
    expect(warn).toHaveBeenCalledTimes(3)
    await expect(store.get('corrupt')).rejects.toThrow('Invalid worktree state')
    await expect(store.get('other')).rejects.toThrow('Did you mean feature/login?')
  })

  it('silently skips a record that disappears while listing', async () => {
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    await store.save(example)
    await symlink(join(root, 'removed.json'), join(store.directory, 'removed.json'))
    expect(await store.list()).toEqual([example])
    expect(warn).not.toHaveBeenCalled()
  })

  it('propagates errors other than a missing directory when listing', async () => {
    await writeFile(store.directory, '')
    await expect(store.list()).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('keeps attached worktrees apart from environments', async () => {
    const attached = new AttachedStore(root)
    const state = {
      schemaVersion: 1 as const,
      name: 'feature/login',
      path: '/worktrees/host/library',
      branch: 'feature/login',
      sourceWorktreePath: '/library',
      configurationPath: null,
      mountPath: 'library',
      host: { gitCommonDir: '/host/.git', repositoryRoot: '/host', name: 'feature/login' },
      status: 'ready' as const,
    }
    await attached.save(state)
    expect(attached.directory).toBe(join(root, 'wt', 'attached'))
    expect(await attached.list()).toEqual([state])
    expect(await store.list()).toEqual([])
  })
})

describe('repository lock', () => {
  it('allows only one owner to acquire the lock and releases it for a retry', async () => {
    const attempts = await Promise.allSettled([
      store.lock('repository'),
      store.lock('repository'),
    ])
    const owners = attempts.filter(result => result.status === 'fulfilled')
    expect(owners).toHaveLength(1)
    expect(attempts.find(result => result.status === 'rejected')).toMatchObject({
      reason: expect.objectContaining({
        message: expect.stringContaining('repository.lock'),
      }),
    })
    await owners[0].value()
    const release = await store.lock('repository')
    await release()
    expect(await readdir(store.directory)).toEqual([])
  })

  it('does not delete an existing lock based on stale observations', async () => {
    await mkdir(store.directory)
    const path = join(store.directory, 'repository.lock')
    await writeFile(path, '12345\n')
    await expect(store.lock('repository')).rejects.toThrow('by PID 12345')
    expect(await readFile(path, 'utf8')).toBe('12345\n')
  })

  it.each([
    [
      'is empty',
      async (path: string) => writeFile(path, ''),
    ],
    [
      'cannot be read',
      async (path: string) => mkdir(path),
    ],
  ])('does not name an owner when the lock file %s', async (_case, createLock) => {
    await mkdir(store.directory)
    await createLock(join(store.directory, 'repository.lock'))
    const error = await store.lock('repository').catch((error: unknown) => error as Error)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(/locked at .*repository\.lock\. Retry when it exits\./)
    expect(error).toMatchObject({ code: 'locked' })
  })

  it('propagates other lock failures and cleans up after them', async () => {
    await expect(store.lock('x'.repeat(300))).rejects.toMatchObject({ code: 'ENAMETOOLONG' })
    expect(await readdir(store.directory)).toEqual([])
  })
})
