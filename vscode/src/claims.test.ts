import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeLog } from '../test/vscode.js'
import { Claims, cleanupInterval, markerLifetime } from './claims.js'

let directory: string
let log: FakeLog

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'wt-claims-'))
  log = new FakeLog()
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

/** Sets the modification time of a file to `age` milliseconds ago. */
async function age(path: string, milliseconds: number) {
  const time = new Date(Date.now() - milliseconds)
  await utimes(path, time, time)
}

describe('claims', () => {
  it('lets the first claim win and every later one lose, with a marker named by the hash of the claim', async () => {
    const markers = join(directory, 'claims')
    const id = JSON.stringify([
      'progress',
      '/code/shop/.git',
      'feature/checkout',
      '2026-12-04T10:15:30.123Z',
    ])
    expect(await new Claims(markers, log).claim(id)).toBe(true)
    expect(await new Claims(markers, log).claim(id)).toBe(false)
    expect(await new Claims(markers, log).claim(`${id} `)).toBe(true)
    expect(await readdir(markers)).toContain(createHash('sha256').update(id).digest('hex'))
    expect(log.lines).toEqual([])
  })

  it('wins a claim it cannot write, and logs why', async () => {
    const file = join(directory, 'file')
    await writeFile(file, '')
    expect(await new Claims(join(file, 'claims'), log).claim('run')).toBe(true)
    expect(log.lines).toEqual([
      expect.stringMatching(/^warn Could not claim a notification in .*claims: /),
    ])
  })

  it('removes markers older than their lifetime, at most once per interval', async () => {
    const claims = new Claims(directory, log)
    const old = join(directory, 'old')
    const recent = join(directory, 'recent')
    await writeFile(old, '')
    await writeFile(recent, '')
    await age(old, markerLifetime + 1000)
    await age(recent, markerLifetime - 60_000)
    // A link whose target is gone cannot be checked, so it stays.
    await symlink(join(directory, 'missing'), join(directory, 'link'))
    await claims.cleanup()
    expect((await readdir(directory)).sort()).toEqual(['link', 'recent'])
    await age(recent, markerLifetime + cleanupInterval)
    expect(await claims.claim('run')).toBe(true)
    expect(await readdir(directory)).toContain('recent')
  })

  it('logs a marker it cannot remove, and still settles the claim', async () => {
    const stuck = join(directory, 'stuck')
    await mkdir(stuck)
    await age(stuck, markerLifetime + 1000)
    expect(await new Claims(directory, log).claim('run')).toBe(true)
    expect(log.lines).toEqual([
      expect.stringMatching(/^warn Could not remove the old marker .*stuck: /),
    ])
  })

  it('cleans up nothing when the folder does not exist yet', async () => {
    await expect(new Claims(join(directory, 'missing'), log).cleanup()).resolves.toBeUndefined()
  })
})
