import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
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

  it('documents the format option and rejects unknown formats', async () => {
    const { stdout } = await execFileAsync(process.execPath, [executable, '--help'])
    expect(stdout).toContain('--format <text|json>')
    await expect(execFileAsync(process.execPath, [executable, 'ls', '--format=yaml']))
      .rejects
      .toMatchObject({
        code: 2,
        stdout: '',
        stderr: expect.stringContaining('Unknown format yaml'),
      })
  })

  it('documents the ls filter and rejects unknown filters', async () => {
    const { stdout } = await execFileAsync(process.execPath, [executable, 'ls', '--help'])
    expect(stdout).toContain('--filter <key=value>')
    await expect(execFileAsync(process.execPath, [
      executable,
      'ls',
      '--filter',
      'colour=red',
    ]))
      .rejects
      .toMatchObject({
        code: 2,
        stdout: '',
        stderr: expect.stringContaining('Unknown filter colour=red'),
      })
  })

  it('does not expose UI helpers as invokable commands', async () => {
    for (const helper of ['finish-operation', 'report-error', 'use-confirmation']) {
      await expect(execFileAsync(process.execPath, [executable, helper]))
        .rejects
        .toMatchObject({
          code: 2,
          stderr: expect.stringContaining('Unknown command'),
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

  it('loads CLI help from a project with a malformed package.json', async () => {
    const cwd = await mkdtemp(resolve(tmpdir(), 'wt-cli-help-'))
    try {
      await writeFile(resolve(cwd, 'package.json'), '{')
      const { stdout } = await execFileAsync(process.execPath, [executable, '--help'], { cwd })
      expect(stdout).toContain('Manage isolated Git worktrees')
    }
    finally {
      await rm(cwd, { recursive: true, force: true })
    }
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

describe('wt --working-dir', () => {
  it('runs in a repository given by --working-dir instead of the current directory', async () => {
    const cwd = await mkdtemp(resolve(tmpdir(), 'wt-cli-workdir-'))
    try {
      await execFileAsync('git', [
        'init',
        '-q',
        resolve(cwd, 'apps/shop'),
      ])
      await expect(execFileAsync(process.execPath, [executable, 'ls', '--format=json'], { cwd }))
        .rejects
        .toMatchObject({ code: 1 })
      const { stdout } = await execFileAsync(process.execPath, [
        executable,
        '-w',
        'apps/shop',
        'ls',
        '--format=json',
      ], { cwd })
      expect(JSON.parse(stdout)).toEqual([])
    }
    finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
