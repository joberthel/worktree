import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const executable = resolve('dist/cli.js')

describe('wt CLI', () => {
  it('documents all supported commands in top-level help', async () => {
    const { stdout } = await execFileAsync(process.execPath, [executable, '--help'])
    for (const command of [
      'create',
      'ls',
      'info',
      'start',
      'stop',
      'restart',
      'docker',
      'reset',
      'rm',
    ])
      expect(stdout).toContain(command)
    for (const helper of ['finish-operation', 'report-error', 'use-confirmation'])
      expect(stdout).not.toContain(helper)
  })

  it('documents create branch selection and exclusivity inputs', async () => {
    const { stdout } = await execFileAsync(process.execPath, [executable, 'create', '--help'])
    expect(stdout).toContain('--branch')
    expect(stdout).toContain('--from')
  })

  it('documents force confirmation bypass for destructive commands', async () => {
    const reset = await execFileAsync(process.execPath, [executable, 'reset', '--help'])
    const remove = await execFileAsync(process.execPath, [executable, 'rm', '--help'])
    expect(reset.stdout).toContain('--force')
    expect(remove.stdout).toContain('--force')
  })

  it('does not expose UI helpers as invokable commands', async () => {
    for (const helper of ['finish-operation', 'report-error', 'use-confirmation']) {
      await expect(execFileAsync(process.execPath, [executable, helper]))
        .rejects
        .toMatchObject({
          code: 1,
          stderr: expect.stringContaining('too many arguments'),
        })
    }
  })

  it('requires the docker passthrough separator and returns a usage error', async () => {
    await expect(execFileAsync(process.execPath, [executable, 'docker', 'feature']))
      .rejects
      .toMatchObject({
        code: 2,
        stderr: expect.stringContaining('Usage: wt docker'),
      })
  })

  it('requires a worktree name before the docker separator outside a managed worktree', async () => {
    await expect(execFileAsync(process.execPath, [executable, 'docker', '--', 'ps']))
      .rejects
      .toMatchObject({
        code: 1,
        stderr: expect.stringContaining('not inside a managed worktree'),
      })
  })
})
