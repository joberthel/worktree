import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const cli = resolve('dist/cli.js')
/** A PID that no process has, on macOS and on Linux. */
const exitedPid = 2_147_483_647
let base: string
let locks: string

async function wt(...args: string[]) {
  return execFileAsync(process.execPath, [cli, ...args], {
    cwd: base,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      WT_FORMAT: '',
    },
    encoding: 'utf8',
  })
}

describe('stale locks', () => {
  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), 'wt-locks-')))
    await execFileAsync('git', ['init', '-q', '-b', 'main', base])
    locks = join(base, '.git', 'wt', 'locks')
    await mkdir(locks, { recursive: true })
  })

  afterEach(async () => {
    await rm(base, { recursive: true, force: true })
  })

  it('takes over the lock of a command that exited on this host and says so', async () => {
    await writeFile(join(locks, 'ghost.lock'), `${JSON.stringify({
      pid: exitedPid,
      host: hostname(),
      command: 'wt create ghost',
    })}\n`)
    // wt start takes the lock before it finds that ghost is no managed worktree.
    await expect(wt('start', 'ghost', '--format', 'json')).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining('"code": "not_found"'),
      stderr: expect.stringContaining(`Took over the lock of worktree ghost from PID ${exitedPid} (wt create ghost, on ${hostname()}), which no longer runs.\n`),
    })
    expect(await readdir(locks)).toEqual([])
  })

  it('keeps a lock of an older wt version until wt unlock removes it', async () => {
    const lock = join(locks, 'ghost.lock')
    await writeFile(lock, `${exitedPid} (started 2026-12-02T13:30:51.123Z): wt create ghost\n`)
    await expect(wt('start', 'ghost', '--format', 'json')).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining('"code": "locked"'),
      stderr: expect.stringContaining('remove the lock with wt unlock ghost.'),
    })
    await expect(wt('unlock', 'ghost', '--format', 'json')).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining('"code": "confirmation_required"'),
    })
    const plan = JSON.parse((await wt('unlock', 'ghost', '--dry-run', '--format', 'json')).stdout) as unknown
    expect(plan).toMatchObject({
      name: 'ghost',
      action: 'unlock',
      completed: false,
      dryRun: true,
      plan: {
        title: 'Remove the lock of worktree ghost?',
        details: [
          { label: 'Lock', value: lock },
          { label: 'Owner', value: `PID ${exitedPid} (wt create ghost, started 2026-12-02T13:30:51.123Z)` },
          { label: 'Status', value: 'Unknown: an older wt version took the lock' },
        ],
      },
    })
    expect(await readdir(locks)).toEqual(['ghost.lock'])
    expect(JSON.parse((await wt('unlock', 'ghost', '--force', '--format', 'json')).stdout)).toEqual({ name: 'ghost', action: 'unlock', completed: true })
    expect(await readdir(locks)).toEqual([])
    await expect(wt('unlock', 'ghost', '--force', '--format', 'json')).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining('"code": "not_locked"'),
    })
  })

  it('refuses to remove a lock while its command runs', async () => {
    // A lock of this test process: it runs, and it recorded no start that could tell otherwise.
    await writeFile(join(locks, 'ghost.lock'), `${JSON.stringify({
      pid: process.pid,
      host: hostname(),
    })}\n`)
    await expect(wt('unlock', 'ghost', '--force')).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('which still runs. Retry when it exits.'),
    })
    expect(await readdir(locks)).toEqual(['ghost.lock'])
  })

  it('removes the repository lock with --repository', async () => {
    await writeFile(join(base, '.git', 'wt', 'repository.lock'), `${exitedPid} (started 2026-12-02T13:30:51.123Z): wt rm ghost\n`)
    expect((await wt('unlock', '--repository', '--force')).stdout).toBe('✓ Unlocked worktree operations\n')
    expect(await readdir(join(base, '.git', 'wt'))).toEqual(['locks'])
  })
})
