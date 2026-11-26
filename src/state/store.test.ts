import type { EnvironmentState } from './store.js'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StateStore } from './store.js'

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

describe('worktree state', () => {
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
    await expect(store.get(example.name)).rejects.toThrow('No managed worktree named feature/login')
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
})
