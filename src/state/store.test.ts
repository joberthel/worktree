import type { EnvironmentState } from './store.js'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runStep, withProgress } from '../operations/progress.js'
import { writeAtomicFile } from './atomic-file.js'
import { AttachedStore, StateStore } from './store.js'

vi.mock('./atomic-file.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./atomic-file.js')>()
  return {
    writeAtomicFile: vi.fn(original.writeAtomicFile),
  }
})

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
  vi.useRealTimers()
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
    expect(await store.get(example.name)).toEqual({
      ...example,
      status: 'resetting',
      step: null,
      startedAt: expect.any(String),
    })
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

describe('operation step', () => {
  const read = async () => JSON.parse(await readFile(join(store.directory, 'feature%2Flogin.json'), 'utf8')) as Record<string, unknown>

  it('records the start and each started step of a running operation and drops them when it ends', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'))
    await withProgress(() => undefined, async () => {
      await store.save({ ...example, status: 'creating' })
      expect(await read()).toMatchObject({
        status: 'creating',
        step: null,
        startedAt: expect.stringMatching(/^2026-12-04T10:00/),
      })
      vi.setSystemTime(new Date('2026-12-04T10:05:00.000Z'))
      await runStep(undefined, 'Copying configured files', async () => {
        await expect.poll(async () => (await read()).step).toBe('Copying configured files')
      })
      await store.save({
        ...example,
        status: 'creating',
        volumes: {},
        step: 'stale',
        startedAt: 'stale',
      })
      expect(await read()).toMatchObject({
        volumes: {},
        step: 'Copying configured files',
        startedAt: expect.stringMatching(/^2026-12-04T10:00/),
      })
      await store.save({ ...example, status: 'failed', error: 'boom' })
      await runStep(undefined, 'Not recorded', async () => undefined)
      await store.save({ ...example, status: 'resetting' })
    })
    const state = await read()
    expect(state).toMatchObject({
      status: 'resetting',
      step: null,
      startedAt: expect.stringMatching(/^2026-12-04T10:05/),
    })
    await store.save({
      ...example,
      status: 'ready',
      step: 'stale',
      startedAt: 'stale',
    })
    expect(await read()).toEqual(example)
  })

  it('records no step outside an operation', async () => {
    await store.save({ ...example, status: 'removing' })
    await runStep(undefined, 'Not recorded', async () => undefined)
    expect(await read()).toMatchObject({ status: 'removing', step: null })
  })

  it('never brings back a removed state', async () => {
    await withProgress(() => undefined, async () => {
      await store.save({ ...example, status: 'removing' })
      const removed = store.remove(example.name)
      await runStep(undefined, 'Removing Git worktree', async () => removed)
    })
    expect(await readdir(store.directory)).toEqual([])
  })

  it('ignores a step it cannot write', async () => {
    await withProgress(() => undefined, async () => {
      await store.save({ ...example, status: 'creating' })
      await chmod(store.directory, 0o500)
      try {
        await runStep(undefined, 'Copying configured files', async () => undefined)
        await expect(store.save({ ...example, status: 'creating' })).rejects.toMatchObject({ code: 'EACCES' })
      }
      finally { await chmod(store.directory, 0o700) }
    })
    expect(await read()).toMatchObject({ status: 'creating', step: null })
  })

  /** Delays the next state write, as a slow disk would, and resolves when it has landed. */
  async function slowNextWrite() {
    const write = vi.mocked(writeAtomicFile).getMockImplementation()!
    return new Promise<void>((landed) => {
      vi.mocked(writeAtomicFile).mockImplementationOnce(async (...args) => {
        await sleep(50)
        await write(...args)
        landed()
      })
    })
  }

  it('lets the final status win over a step that is still being written', async () => {
    await withProgress(() => undefined, async () => {
      await store.save({ ...example, status: 'creating' })
      const stepWritten = slowNextWrite()
      const step = runStep(undefined, 'Copying configured files', async () => undefined)
      await store.save(example)
      await step
      await stepWritten
    })
    expect(await read()).toEqual(example)
  })

  it('lets a removal win over a step that is still being written', async () => {
    await withProgress(() => undefined, async () => {
      await store.save({ ...example, status: 'removing' })
      const stepWritten = slowNextWrite()
      const step = runStep(undefined, 'Removing Git worktree', async () => undefined)
      await store.remove(example.name)
      await step
      await stepWritten
    })
    expect(await readdir(store.directory)).toEqual([])
  })

  it('stops recording steps once another store of the directory saves the final status', async () => {
    await withProgress(() => undefined, async () => {
      await store.save({ ...example, status: 'creating' })
      await new StateStore(root).save(example)
      await runStep(undefined, 'Not recorded', async () => undefined)
      await store.save(example)
    })
    expect(await read()).toEqual(example)
  })
})

describe('repository lock', () => {
  it('allows only one owner to acquire the lock and releases it for a retry', async () => {
    const attempts = await Promise.allSettled([
      store.lockRepository(0),
      store.lockRepository(0),
    ])
    const owners = attempts.filter(result => result.status === 'fulfilled')
    expect(owners).toHaveLength(1)
    expect(attempts.find(result => result.status === 'rejected')).toMatchObject({
      reason: expect.objectContaining({
        message: expect.stringContaining('repository.lock'),
      }),
    })
    await owners[0].value()
    const release = await store.lockRepository(0)
    await release()
    expect(await readdir(store.directory)).toEqual([])
  })

  it('waits for the owner to release the lock', async () => {
    const release = await store.lockRepository(0)
    const waiting = store.lockRepository(5000)
    await new Promise(resolve => setTimeout(resolve, 150))
    await release()
    await (await waiting)()
    expect(await readdir(store.directory)).toEqual([])
  })

  it('gives up waiting after the timeout', async () => {
    const release = await store.lockRepository(0)
    await expect(store.lockRepository(150)).rejects.toMatchObject({ code: 'locked' })
    await release()
  })

  it('runs work under the lock and releases it when the work fails', async () => {
    await expect(store.withRepositoryLock(async () => {
      await expect(store.lockRepository(0)).rejects.toMatchObject({ code: 'locked' })
      throw new Error('failed')
    })).rejects.toThrow('failed')
    await (await store.lockRepository(0))()
  })

  it('records the owner, its host, and its command', async () => {
    const { argv } = process
    process.argv = ['node', '/bin/wt', 'create', 'topic']
    try {
      const release = await store.lockRepository(0)
      const owner = JSON.parse(await readFile(join(store.directory, 'repository.lock'), 'utf8')) as Record<string, unknown>
      expect(owner).toMatchObject({
        pid: process.pid,
        host: hostname(),
        command: 'wt create topic',
      })
      await release()
    }
    finally { process.argv = argv }
  })

  it('keeps a lock of wt 1.4.0 or older, whose host it cannot check', async () => {
    await mkdir(store.directory)
    const path = join(store.directory, 'repository.lock')
    await writeFile(path, '12345 (started 2026-12-02T13:30:51.123Z): wt rm topic\n')
    await expect(store.lockRepository(0)).rejects.toThrow(`Worktree operations are locked at ${path} by PID 12345 (wt rm topic, started 2026-12-02T13:30:51.123Z). Retry when it exits.`)
    await expect(store.lockRepository(0)).rejects.toThrow('remove the lock with wt unlock --repository.')
    expect(await readFile(path, 'utf8')).toBe('12345 (started 2026-12-02T13:30:51.123Z): wt rm topic\n')
  })

  it('takes over a repository lock whose command exited on this host', async () => {
    await mkdir(store.directory)
    const path = join(store.directory, 'repository.lock')
    await writeFile(path, `${JSON.stringify({
      pid: 2_147_483_647,
      host: hostname(),
      command: 'wt rm topic',
    })}\n`)
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    await (await store.lockRepository(0))()
    expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/^Took over the repository lock from PID 2147483647 \(wt rm topic, on .+\), which no longer runs\.\n$/))
    expect(await readdir(store.directory)).toEqual([])
  })

  it('finds the owner of the repository lock', async () => {
    expect(await store.inspectRepositoryLock()).toBeUndefined()
    const release = await store.lockRepository(0)
    expect(await store.inspectRepositoryLock()).toMatchObject({
      path: join(store.directory, 'repository.lock'),
      owner: { pid: process.pid },
      status: 'running',
    })
    await release()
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
    const error = await store.lockRepository(0).catch((error: unknown) => error as Error)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(/locked at .*repository\.lock\. The lock file does not name its owner\. If no wt command holds the lock, remove the lock with wt unlock --repository\.$/)
    expect(error).toMatchObject({ code: 'locked' })
  })
})

describe('worktree lock', () => {
  it('locks each worktree on its own and apart from the repository', async () => {
    const feature = await store.lockWorktree('feature/login')
    const other = await store.lockWorktree('other')
    const repository = await store.lockRepository(0)
    await expect(store.lockWorktree('Feature/Login')).rejects.toMatchObject({
      code: 'locked',
      message: expect.stringMatching(/^Worktree Feature\/Login is busy: it is locked at .*feature%2Flogin\.lock by PID \d+ .*\. Retry when it exits\.$/),
    })
    expect(await store.inspectWorktreeLock('FEATURE/login')).toMatchObject({
      path: join(store.directory, 'locks', 'feature%2Flogin.lock'),
      status: 'running',
    })
    expect(await store.inspectWorktreeLock('missing')).toBeUndefined()
    await Promise.all([
      feature(),
      other(),
      repository(),
    ])
    expect(await readdir(join(store.directory, 'locks'))).toEqual([])
  })

  it('does not share a lock file with the repository lock', async () => {
    const repository = await store.lockRepository(0)
    await (await store.lockWorktree('repository'))()
    await repository()
  })

  it('propagates other lock failures and cleans up after them', async () => {
    await expect(store.lockWorktree('x'.repeat(300))).rejects.toMatchObject({ code: 'ENAMETOOLONG' })
    expect(await readdir(join(store.directory, 'locks'))).toEqual([])
  })
})
