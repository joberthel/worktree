import type { Exec } from './cli.js'
import process from 'node:process'
import { describe, expect, it, vi } from 'vitest'
import { execProgram, Wt, WtError, WtNotFoundError } from './cli.js'

function failure(properties: { code?: string | number, stdout?: string, stderr?: string, message?: string }) {
  return Object.assign(new Error(properties.message ?? 'Command failed'), properties)
}

function wtWith(exec: Exec, executable = '/usr/local/bin/wt') {
  return new Wt(() => executable, exec)
}

describe('execProgram', () => {
  it('resolves with the output of the program and turns off colors', async () => {
    const result = await execProgram(process.execPath, ['-e', 'process.stdout.write(process.env.NO_COLOR); process.stderr.write("note")'], process.cwd())
    expect(result).toEqual({ stdout: '1', stderr: 'note' })
  })

  it('rejects with the output of a program that fails', async () => {
    await expect(execProgram(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)'], process.cwd()))
      .rejects
      .toMatchObject({ code: 3, stdout: 'out', stderr: 'err' })
  })
})

describe('wt', () => {
  it('runs the configured executable with JSON output in the given directory', async () => {
    const exec = vi.fn<Exec>(async () => ({ stdout: '[{"name":"feature/login"}]', stderr: '' }))
    await expect(wtWith(exec).list('/code/shop')).resolves.toEqual([
      { name: 'feature/login' },
    ])
    expect(exec).toHaveBeenCalledWith('/usr/local/bin/wt', ['ls', '--format', 'json'], '/code/shop')
  })

  it('asks wt info about one environment', async () => {
    const exec = vi.fn<Exec>(async () => ({ stdout: '{"name":"feature/login","containers":[]}', stderr: '' }))
    await expect(wtWith(exec).info('feature/login', '/code/shop')).resolves.toEqual({ name: 'feature/login', containers: [] })
    expect(exec).toHaveBeenCalledWith('/usr/local/bin/wt', [
      'info',
      'feature/login',
      '--format',
      'json',
    ], '/code/shop')
  })

  it('asks wt info about the main checkout', async () => {
    const exec = vi.fn<Exec>(async () => ({ stdout: '{"path":"/code/shop","containers":[]}', stderr: '' }))
    await expect(wtWith(exec).main('/code/worktrees/shop')).resolves.toEqual({ path: '/code/shop', containers: [] })
    expect(exec).toHaveBeenCalledWith('/usr/local/bin/wt', [
      'info',
      '--main',
      '--format',
      'json',
    ], '/code/worktrees/shop')
  })

  it('runs wt with text output, so that WT_FORMAT=json does not change it, and returns what it prints', async () => {
    const exec = vi.fn<Exec>(async () => ({ stdout: 'Worktree  feature/login\n', stderr: '' }))
    await expect(wtWith(exec).text(['info', 'feature/login'], '/code/shop')).resolves.toBe('Worktree  feature/login\n')
    expect(exec).toHaveBeenCalledWith('/usr/local/bin/wt', [
      'info',
      'feature/login',
      '--format',
      'text',
    ], '/code/shop')
  })

  it('reports the error that wt prints as text, without its mark', async () => {
    const error = await wtWith(async () => Promise.reject(failure({ code: 1, stderr: '✗ Worktree feature/gone is not managed by wt.\n' })))
      .text(['info', 'feature/gone'], '/code/shop')
      .catch((error: unknown) => error)
    expect(error).toBeInstanceOf(WtError)
    expect(error).toMatchObject({ code: 'error', message: 'Worktree feature/gone is not managed by wt.' })
    await expect(wtWith(async () => Promise.reject(failure({ code: 'ENOENT' })), 'wt').text(['info', 'feature/login'], '/code/shop'))
      .rejects
      .toBeInstanceOf(WtNotFoundError)
  })

  it('reads the version', async () => {
    const exec = vi.fn<Exec>(async () => ({ stdout: '{"version":"1.5.0"}\n', stderr: '' }))
    await expect(wtWith(exec).version('/code/shop')).resolves.toBe('1.5.0')
    expect(exec).toHaveBeenCalledWith('/usr/local/bin/wt', ['--version', '--format', 'json'], '/code/shop')
  })

  it.each(['ENOENT', 'EACCES'])('reports a missing executable when starting it fails with %s', async (code) => {
    const error = await wtWith(async () => Promise.reject(failure({ code })), 'wt').list('/code/shop').catch((error: unknown) => error)
    expect(error).toBeInstanceOf(WtNotFoundError)
    expect(error).toMatchObject({ executable: 'wt', message: 'Could not run wt. Install wt or set the wt.path setting.' })
  })

  it('reports the error code and message that wt prints as JSON', async () => {
    const stdout = JSON.stringify({
      error: { code: 'invalid_config', message: '.wt.yml is not valid YAML.' },
    })
    const error = await wtWith(async () => Promise.reject(failure({ code: 1, stdout, stderr: '.wt.yml is not valid YAML.' })))
      .list('/code/shop')
      .catch((error: unknown) => error)
    expect(error).toBeInstanceOf(WtError)
    expect(error).toMatchObject({ code: 'invalid_config', message: '.wt.yml is not valid YAML.' })
  })

  it.each([
    ['plain text on stdout', 'Usage: wt ls'],
    ['JSON without an error object', '{"name":"feature/login"}'],
    ['an error object without a code', '{"error":{"message":"broken"}}'],
  ])('falls back to stderr when stdout has %s', async (_case, stdout) => {
    const error = await wtWith(async () => Promise.reject(failure({ code: 2, stdout, stderr: '  Unknown option --format\n' })))
      .list('/code/shop')
      .catch((error: unknown) => error)
    expect(error).toMatchObject({ code: 'error', message: 'Unknown option --format' })
  })

  it('falls back to the error message when wt printed nothing', async () => {
    const error = await wtWith(async () => Promise.reject(failure({ code: 1, message: 'Command failed: wt ls' })))
      .list('/code/shop')
      .catch((error: unknown) => error)
    expect(error).toMatchObject({ code: 'error', message: 'Command failed: wt ls' })
  })

  it('fails when a successful run prints no JSON', async () => {
    const error = await wtWith(async () => ({ stdout: 'wt 1.0.0', stderr: '' }), 'wt')
      .version('/code/shop')
      .catch((error: unknown) => error)
    expect(error).toBeInstanceOf(WtError)
    expect(error).toMatchObject({ code: 'error', message: 'wt --version printed no JSON. Update wt.' })
  })
})
