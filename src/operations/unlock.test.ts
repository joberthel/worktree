import type { LockOwner } from '../state/lock-file.js'
import type { AttachedState } from '../state/store.js'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttachedStore } from '../state/store.js'
import { unlockEnvironment } from './unlock.js'

const repositoryInfo = vi.hoisted(() => vi.fn())
vi.mock('../git/repository.js', async original => ({
  ...await original<typeof import('../git/repository.js')>(),
  repositoryInfo,
}))

/** A PID that no process has, on macOS and on Linux. */
const exitedPid = 2_147_483_647
const exited = {
  pid: exitedPid,
  host: hostname(),
  command: 'wt create topic',
}
const note = 'Remove a lock only when its command no longer runs: two wt commands that change the same worktrees at once can break them.'

let base: string
let plugin: string
let host: string

async function writeLock(path: string, owner: LockOwner | string) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, typeof owner === 'string'
    ? owner
    : `${JSON.stringify(owner)}\n`)
}

function worktreeLock(common: string, file: string) {
  return join(common, 'wt', 'locks', file)
}

async function files(common: string) {
  return readdir(join(common, 'wt', 'locks')).catch(() => [])
}

async function attach() {
  const state: AttachedState = {
    schemaVersion: 1,
    name: 'feat/x',
    path: join(base, 'worktrees', 'demo--feat--x', 'plugins', 'demo'),
    branch: 'feat/x',
    sourceWorktreePath: join(base, 'plugin'),
    configurationPath: null,
    mountPath: 'plugins/demo',
    host: {
      gitCommonDir: host,
      repositoryRoot: join(base, 'host'),
      name: 'demo/feat/x',
    },
    status: 'ready',
  }
  await new AttachedStore(plugin).save(state)
}

async function withTTY<T>(isTTY: boolean, operation: () => Promise<T>) {
  const previous = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: isTTY })
  try {
    return await operation()
  }
  finally {
    if (previous)
      Object.defineProperty(process.stdin, 'isTTY', previous)
    else
      Reflect.deleteProperty(process.stdin, 'isTTY')
  }
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'wt-unlock-'))
  plugin = join(base, 'plugin', '.git')
  host = join(base, 'host', '.git')
  repositoryInfo.mockResolvedValue({
    root: join(base, 'plugin'),
    repositoryRoot: join(base, 'plugin'),
    gitCommonDir: plugin,
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(base, { recursive: true, force: true })
})

describe('unlocking a worktree', () => {
  it('fails when nothing is locked', async () => {
    await expect(unlockEnvironment('topic', base, true)).rejects.toMatchObject({ code: 'not_locked', message: 'Worktree topic is not locked.' })
    await expect(unlockEnvironment(undefined, base, true)).rejects.toMatchObject({ code: 'not_locked', message: 'Worktree operations are not locked.' })
  })

  it('removes a lock whose command no longer runs without asking when forced', async () => {
    await writeLock(worktreeLock(plugin, 'topic.lock'), exited)
    await expect(unlockEnvironment('Topic', base, true)).resolves.toBe(true)
    expect(await files(plugin)).toEqual([])
  })

  it('asks before it removes a lock, and keeps it when the answer is no', async () => {
    const path = worktreeLock(plugin, 'topic.lock')
    await writeLock(path, '12345 (started 2026-12-02T13:30:51.123Z): wt create topic\n')
    const confirm = vi.fn().mockResolvedValue(false)
    await expect(unlockEnvironment('topic', base, false, confirm)).resolves.toBe(false)
    expect(confirm).toHaveBeenCalledExactlyOnceWith({
      title: 'Remove the lock of worktree topic?',
      details: [
        { label: 'Lock', value: path },
        { label: 'Owner', value: 'PID 12345 (wt create topic, started 2026-12-02T13:30:51.123Z)' },
        { label: 'Status', value: 'Unknown: an older wt version took the lock' },
      ],
      note,
      action: 'Remove',
    })
    expect(await files(plugin)).toEqual(['topic.lock'])
    confirm.mockResolvedValue(true)
    await expect(unlockEnvironment('topic', base, false, confirm)).resolves.toBe(true)
    expect(await files(plugin)).toEqual([])
  })

  it('shows the state of each owner and a takeover that was interrupted', async () => {
    const path = worktreeLock(plugin, 'topic.lock')
    await writeLock(path, '')
    await writeLock(`${path}.takeover`, exited)
    const confirm = vi.fn().mockResolvedValue(true)
    await unlockEnvironment('topic', base, false, confirm)
    expect(confirm.mock.calls[0][0].details).toEqual([
      { label: 'Lock', value: path },
      { label: 'Status', value: 'Unknown: the lock file does not name its owner' },
      { label: 'Takeover', value: `${path}.takeover by PID ${exitedPid} (wt create topic, on ${hostname()})` },
    ])
    expect(await files(plugin)).toEqual([])
    await writeLock(path, { pid: exitedPid, host: 'elsewhere' })
    await writeLock(`${path}.takeover`, '')
    await unlockEnvironment('topic', base, false, confirm)
    expect(confirm.mock.calls[1][0].details).toEqual([
      { label: 'Lock', value: path },
      { label: 'Owner', value: `PID ${exitedPid} (on elsewhere)` },
      { label: 'Status', value: 'Unknown: wt cannot check whether it still runs on elsewhere' },
      { label: 'Takeover', value: `${path}.takeover` },
    ])
    expect(await files(plugin)).toEqual([])
  })

  it.each([
    ['its command', 'topic.lock'],
    ['the command that takes it over', 'topic.lock.takeover'],
  ])('refuses while %s runs', async (_case, file) => {
    await writeLock(worktreeLock(plugin, 'topic.lock'), exited)
    await writeLock(worktreeLock(plugin, file), {
      pid: process.pid,
      host: hostname(),
      command: 'wt rm topic',
    })
    await expect(unlockEnvironment('topic', base, true)).rejects.toMatchObject({
      code: 'locked',
      message: `The lock at ${worktreeLock(plugin, file)} is held by PID ${process.pid} (wt rm topic, on ${hostname()}), which still runs. Retry when it exits.`,
    })
    expect(await files(plugin)).toContain(file)
  })

  it('needs a terminal or --force', async () => {
    await writeLock(worktreeLock(plugin, 'topic.lock'), exited)
    await withTTY(false, async () => {
      await expect(unlockEnvironment('topic', base)).rejects.toMatchObject({ code: 'confirmation_required' })
    })
    expect(await files(plugin)).toEqual(['topic.lock'])
  })
})

describe('unlocking a worktree of a nested repository', () => {
  it('removes its lock and the lock of its host worktree', async () => {
    await attach()
    await writeLock(worktreeLock(plugin, 'feat%2Fx.lock'), exited)
    await writeLock(worktreeLock(host, 'demo%2Ffeat%2Fx.lock'), exited)
    const confirm = vi.fn().mockResolvedValue(true)
    await expect(unlockEnvironment('feat/x', base, false, confirm)).resolves.toBe(true)
    expect(confirm.mock.calls[0][0]).toMatchObject({
      title: 'Remove the locks of worktree feat/x?',
      details: expect.arrayContaining([
        {
          label: 'Lock',
          value: worktreeLock(plugin, 'feat%2Fx.lock'),
        },
        {
          label: 'Lock',
          value: worktreeLock(host, 'demo%2Ffeat%2Fx.lock'),
        },
      ]),
    })
    expect([
      ...await files(plugin),
      ...await files(host),
    ]).toEqual([])
  })

  it('finds the lock of its host worktree by the name in a busy error', async () => {
    await attach()
    await writeLock(worktreeLock(host, 'demo%2Ffeat%2Fx.lock'), exited)
    await expect(unlockEnvironment('Demo/Feat/X', base, true)).resolves.toBe(true)
    expect(await files(host)).toEqual([])
  })

  it('removes the repository locks of its repository and its host repository', async () => {
    await attach()
    await writeLock(join(plugin, 'wt', 'repository.lock'), exited)
    await writeLock(join(host, 'wt', 'repository.lock'), exited)
    const confirm = vi.fn().mockResolvedValue(true)
    await expect(unlockEnvironment(undefined, base, false, confirm)).resolves.toBe(true)
    expect(confirm.mock.calls[0][0]).toMatchObject({
      title: 'Remove the repository locks?',
      note,
    })
    expect(await readdir(join(host, 'wt'))).toEqual([])
    expect(await readdir(join(plugin, 'wt'))).toEqual(['attached'])
  })
})
