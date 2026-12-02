import type { LockOwner } from './lock-file.js'
import { writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireLock, describeOwner, inspectLock, parseOwner, removeLock } from './lock-file.js'
import { processStart } from './process-start.js'

const { processStart: actualStart } = await vi.importActual<typeof import('./process-start.js')>('./process-start.js')
vi.mock('./process-start.js', () => ({
  processStart: vi.fn(),
}))

/** A PID that no process has, on macOS and on Linux. */
const exitedPid = 2_147_483_647
const host = hostname()
const label = {
  busy: 'Worktree topic is busy: it is locked',
  lock: 'the lock of worktree topic',
  unlock: 'wt unlock topic',
}

let root: string
let path: string

async function writeLock(file: string, owner: LockOwner) {
  await writeFile(file, `${JSON.stringify(owner)}\n`)
}

function failKill(code: string) {
  return vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error(`kill ${code}`), { code })
  })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wt-lock-'))
  path = join(root, 'topic.lock')
  vi.mocked(processStart).mockImplementation(actualStart)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe('lock owners', () => {
  it('records this command, its host, and when its process started', async () => {
    const { argv } = process
    process.argv = ['node', '/bin/wt', 'create', 'topic']
    try {
      const unlock = await acquireLock(path, label)
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
        pid: process.pid,
        host,
        started: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
        processStart: await actualStart(process.pid),
        command: 'wt create topic',
      })
      await unlock()
      expect(await readdir(root)).toEqual([])
    }
    finally { process.argv = argv }
  })

  it('reads the owners that this and older wt versions recorded', () => {
    expect(parseOwner('{"pid":12,"host":"box","started":"2026-12-02T13:30:51.123Z","processStart":"98765","command":"wt rm topic"}\n')).toEqual({
      pid: 12,
      host: 'box',
      started: '2026-12-02T13:30:51.123Z',
      processStart: '98765',
      command: 'wt rm topic',
    })
    expect(parseOwner('12 (started 2026-12-02T13:30:51.123Z): wt create topic\n')).toEqual({
      pid: 12,
      started: '2026-12-02T13:30:51.123Z',
      command: 'wt create topic',
    })
    expect(parseOwner('12345\n')).toEqual({ pid: 12345 })
    for (const record of ['', 'busy', '0', '{"pid":0}'])
      expect(parseOwner(record)).toBeUndefined()
  })

  it('describes an owner with the details it has', () => {
    expect(describeOwner({
      pid: 12,
      host: 'box',
      started: '2026-12-02T13:30:51.123Z',
      command: 'wt rm topic',
    })).toBe('PID 12 (wt rm topic, started 2026-12-02T13:30:51.123Z on box)')
    expect(describeOwner({ pid: 12, started: '2026-12-02T13:30:51.123Z' })).toBe('PID 12 (started 2026-12-02T13:30:51.123Z)')
    expect(describeOwner({ pid: 12, host: 'box' })).toBe('PID 12 (on box)')
    expect(describeOwner({ pid: 12 })).toBe('PID 12')
  })
})

describe('taking over stale locks', () => {
  it('takes over a lock whose command exited on this host and says so', async () => {
    await writeLock(path, {
      pid: exitedPid,
      host,
      started: '2026-12-02T13:30:51.123Z',
      command: 'wt create topic',
    })
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const unlock = await acquireLock(path, label)
    expect(stderr).toHaveBeenCalledExactlyOnceWith(`Took over the lock of worktree topic from PID ${exitedPid} (wt create topic, started 2026-12-02T13:30:51.123Z on ${host}), which no longer runs.\n`)
    expect(parseOwner(await readFile(path, 'utf8'))).toMatchObject({ pid: process.pid, host })
    expect(await readdir(root)).toEqual(['topic.lock'])
    await unlock()
    expect(await readdir(root)).toEqual([])
  })

  it('takes over a lock whose PID now belongs to a process that started at another time', async () => {
    await writeLock(path, { pid: process.pid, host, processStart: 'an earlier start' })
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    await (await acquireLock(path, label))()
    expect(await readdir(root)).toEqual([])
  })

  it('lets only one of two commands take over the same stale lock', async () => {
    await writeLock(path, { pid: exitedPid, host })
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const attempts = await Promise.allSettled([
      acquireLock(path, label),
      acquireLock(path, label),
    ])
    const owners = attempts.filter(result => result.status === 'fulfilled')
    expect(owners).toHaveLength(1)
    expect(attempts.find(result => result.status === 'rejected')).toMatchObject({
      reason: expect.objectContaining({ code: 'locked' }),
    })
    expect(stderr).toHaveBeenCalledOnce()
    await owners[0].value()
    expect(await readdir(root)).toEqual([])
  })

  it('does not replace a lock that another command acquired while it was checked', async () => {
    await writeLock(path, { pid: exitedPid, host })
    const current = `${JSON.stringify({ pid: process.pid, host })}\n`
    vi.spyOn(process, 'kill').mockImplementationOnce(() => {
      writeFileSync(path, current)
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
    })
    await expect(acquireLock(path, label)).rejects.toMatchObject({
      code: 'locked',
      message: `Worktree topic is busy: it is locked at ${path} by PID ${process.pid} (on ${host}). Retry when it exits.`,
    })
    expect(await readFile(path, 'utf8')).toBe(current)
    expect(await readdir(root)).toEqual(['topic.lock'])
  })

  it('gives up when another command claims the takeover first', async () => {
    await writeLock(path, { pid: exitedPid, host })
    await symlink(join(root, 'missing'), `${path}.takeover`)
    await expect(acquireLock(path, label)).rejects.toMatchObject({
      code: 'locked',
      message: `Worktree topic is busy: it is locked at ${path} by PID ${exitedPid} (on ${host}). It no longer runs. Retry.`,
    })
  })

  it.each([
    [
      'runs',
      { pid: process.pid, host },
      'It no longer runs, and another wt command is taking the lock over. Retry when that command exits.',
    ],
    [
      'was killed',
      { pid: exitedPid, host },
      'It no longer runs, but another command did not finish taking the lock over. Remove the lock with wt unlock topic.',
    ],
  ])('leaves a stale lock alone while the command that takes it over %s', async (_case, taker, advice) => {
    await writeLock(path, { pid: exitedPid, host })
    await writeLock(`${path}.takeover`, taker)
    await expect(acquireLock(path, label)).rejects.toMatchObject({
      code: 'locked',
      message: `Worktree topic is busy: it is locked at ${path} by PID ${exitedPid} (on ${host}). ${advice}`,
    })
    expect(parseOwner(await readFile(path, 'utf8'))).toEqual({ pid: exitedPid, host })
  })
})

describe('locks that are kept', () => {
  it.each([
    [
      'its process started when it recorded',
      async () => writeLock(path, { pid: process.pid, host, processStart: await actualStart(process.pid) }),
    ],
    [
      'it recorded no start',
      async () => writeLock(path, { pid: process.pid, host }),
    ],
    [
      'the start of its process cannot be read',
      async () => {
        await writeLock(path, { pid: 4242, host, processStart: 'recorded' })
        vi.spyOn(process, 'kill').mockReturnValue(true)
        vi.mocked(processStart).mockImplementation(async pid => pid === 4242
          ? undefined
          : actualStart(pid))
      },
    ],
    [
      'it runs as another user',
      async () => {
        await writeLock(path, { pid: exitedPid, host })
        failKill('EPERM')
      },
    ],
  ])('keeps the lock while its command runs: %s', async (_case, setup) => {
    await setup()
    const record = await readFile(path, 'utf8')
    await expect(acquireLock(path, label)).rejects.toMatchObject({
      code: 'locked',
      message: expect.stringMatching(/^Worktree topic is busy: it is locked at .*topic\.lock by PID \d+ \(on .+\)\. Retry when it exits\.$/),
    })
    expect(await readFile(path, 'utf8')).toBe(record)
  })

  it.each([
    [
      'it ran on another host',
      async () => writeLock(path, { pid: exitedPid, host: 'elsewhere', command: 'wt rm topic' }),
      ` by PID ${exitedPid} (wt rm topic, on elsewhere). Retry when it exits. If it no longer runs on elsewhere, remove the lock with wt unlock topic.`,
    ],
    [
      'an older wt version took it',
      async () => writeFile(path, `${exitedPid} (started 2026-12-02T13:30:51.123Z): wt create topic\n`),
      ` by PID ${exitedPid} (wt create topic, started 2026-12-02T13:30:51.123Z). Retry when it exits. An older wt version took the lock, so wt cannot check whether it still runs. If it does not, remove the lock with wt unlock topic.`,
    ],
    [
      'its PID cannot be checked',
      async () => {
        await writeLock(path, { pid: exitedPid, host })
        failKill('EINVAL')
      },
      ` by PID ${exitedPid} (on ${host}). Retry when it exits. If it no longer runs, remove the lock with wt unlock topic.`,
    ],
    [
      'the lock file names no owner',
      async () => writeFile(path, ''),
      '. The lock file does not name its owner. If no wt command holds the lock, remove the lock with wt unlock topic.',
    ],
    [
      'the lock file cannot be read',
      async () => mkdir(path),
      '. The lock file does not name its owner. If no wt command holds the lock, remove the lock with wt unlock topic.',
    ],
  ])('tells how to remove a lock it cannot check when %s', async (_case, setup, details) => {
    await setup()
    await expect(acquireLock(path, label)).rejects.toMatchObject({
      code: 'locked',
      message: `Worktree topic is busy: it is locked at ${path}${details}`,
    })
    expect(await readdir(root)).toEqual(['topic.lock'])
  })

  it('looks again a few times when the lock disappears while it is read', async () => {
    await symlink(join(root, 'missing'), path)
    await expect(acquireLock(path, label)).rejects.toMatchObject({
      code: 'locked',
      message: `Worktree topic is busy: it is locked at ${path}. Retry.`,
    })
  })

  it('passes on other failures and cleans up after them', async () => {
    await expect(acquireLock(join(root, `${'x'.repeat(300)}.lock`), label)).rejects.toMatchObject({ code: 'ENAMETOOLONG' })
    expect(await readdir(root)).toEqual([])
  })
})

describe('releasing locks', () => {
  it('leaves a lock that another command owns by now', async () => {
    const unlock = await acquireLock(path, label)
    await writeLock(path, { pid: exitedPid, host: 'elsewhere' })
    await unlock()
    expect(parseOwner(await readFile(path, 'utf8'))).toEqual({ pid: exitedPid, host: 'elsewhere' })
  })

  it('does not fail when the lock is gone already', async () => {
    const unlock = await acquireLock(path, label)
    await rm(path)
    await expect(unlock()).resolves.toBeUndefined()
  })
})

describe('inspecting and removing locks', () => {
  it('finds a lock, its owner, and a takeover of it', async () => {
    expect(await inspectLock(path)).toBeUndefined()
    await writeLock(path, { pid: exitedPid, host })
    await writeFile(`${path}.takeover`, '')
    expect(await inspectLock(path)).toEqual({
      path,
      record: `${JSON.stringify({ pid: exitedPid, host })}\n`,
      owner: { pid: exitedPid, host },
      status: 'exited',
      takeover: { path: `${path}.takeover`, record: '', status: 'unknown' },
    })
  })

  it('removes an unchanged lock together with the takeover that was found', async () => {
    await writeLock(path, { pid: exitedPid, host })
    await writeLock(`${path}.takeover`, { pid: exitedPid, host: 'elsewhere' })
    await removeLock((await inspectLock(path))!)
    expect(await readdir(root)).toEqual([])
  })

  it('does not fail when the lock is gone already', async () => {
    await writeLock(path, { pid: exitedPid, host })
    const held = (await inspectLock(path))!
    await rm(path)
    await removeLock(held)
    expect(await readdir(root)).toEqual([])
  })

  it.each([
    [
      'the lock changed',
      async () => writeLock(path, { pid: process.pid, host }),
    ],
    [
      'another command takes the lock over',
      async () => writeLock(`${path}.takeover`, { pid: process.pid, host }),
    ],
  ])('refuses to remove a lock when %s since it was inspected', async (_case, change) => {
    await writeLock(path, { pid: exitedPid, host })
    const held = (await inspectLock(path))!
    await change()
    await expect(removeLock(held)).rejects.toMatchObject({
      code: 'changed',
      message: `The lock at ${path} changed while waiting. Retry the command.`,
    })
    expect(await readFile(path, 'utf8')).not.toBe('')
  })

  it('keeps a takeover that another command started since it was inspected', async () => {
    await writeLock(path, { pid: exitedPid, host })
    await writeLock(`${path}.takeover`, { pid: exitedPid, host })
    const held = (await inspectLock(path))!
    await writeLock(`${path}.takeover`, { pid: process.pid, host })
    await expect(removeLock(held)).rejects.toMatchObject({ code: 'changed' })
    expect(parseOwner(await readFile(`${path}.takeover`, 'utf8'))).toEqual({ pid: process.pid, host })
  })

  it('passes on a failure to remove the lock file', async () => {
    await mkdir(path)
    await expect(removeLock((await inspectLock(path))!)).rejects.toMatchObject({
      code: expect.stringMatching(/^E(?:PERM|ISDIR)$/),
    })
    expect(await readdir(root)).toEqual(['topic.lock'])
  })
})
