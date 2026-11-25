import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runHook, validateHook } from './hooks.js'

const run = vi.hoisted(() => vi.fn())
vi.mock('./process.js', () => ({ run }))

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map(async path => rm(path, { recursive: true, force: true })))
})

describe('startup hooks', () => {
  it('validates executable path hooks and accepts inline scripts without a file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-hooks-'))
    directories.push(root)
    const scriptPath = join(root, 'start.sh')
    await writeFile(scriptPath, '#!/bin/sh\n')
    await chmod(scriptPath, 0o755)
    await expect(validateHook('start.sh', root)).resolves.toBeUndefined()
    await expect(validateHook({ script: 'echo inline' }, root)).resolves.toBeUndefined()
    await expect(validateHook('missing.sh', root)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('runs path hooks directly and inline scripts through sh with the same environment', async () => {
    const env = { WORKTREE_NAME: 'feature' }
    run.mockResolvedValue('')
    await runHook('scripts/start.sh', '/repo/feature', env)
    expect(run).toHaveBeenNthCalledWith(1, resolve('/repo/feature', 'scripts/start.sh'), [], '/repo/feature', env, true)
    const script = 'set -eu\necho "$WORKTREE_NAME"'
    await runHook({ script }, '/repo/feature', env)
    expect(run).toHaveBeenNthCalledWith(2, '/bin/sh', ['-c', script], '/repo/feature', env, true)
  })

  it('captures hook output instead of inheriting the terminal when an observer is provided', async () => {
    const env = { WORKTREE_NAME: 'feature' }
    const onOutput = vi.fn()
    run.mockResolvedValue('logged')
    await runHook('scripts/before.sh', '/repo/feature', env, onOutput)
    expect(run).toHaveBeenCalledWith(resolve('/repo/feature', 'scripts/before.sh'), [], '/repo/feature', env, false, onOutput)
    await runHook({ script: 'echo inline' }, '/repo/feature', env, onOutput)
    expect(run).toHaveBeenCalledWith('/bin/sh', ['-c', 'echo inline'], '/repo/feature', env, false, onOutput)
  })
})
