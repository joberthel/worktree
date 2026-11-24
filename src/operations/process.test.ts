import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { run } from './process.js'

describe('subprocess runner', () => {
  it('passes arguments without shell interpolation and captures output', async () => {
    await expect(run(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', 'a; b'], process.cwd()))
      .resolves
      .toBe('a; b')
  })

  it('rejects nonzero child exits with a useful command error', async () => {
    await expect(run(process.execPath, ['-e', 'process.stderr.write("bad"); process.exit(7)'], process.cwd()))
      .rejects
      .toThrow(/failed \(7\): bad/)
  })

  it.each(['SIGINT', 'SIGTERM'] as const)('forwards %s and reports a signaled child', async (signal) => {
    const child = run(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], process.cwd())
    setTimeout(() => process.emit(signal), 30)
    await expect(child).rejects.toThrow(`failed (${signal})`)
  })

  it('rejects when the requested executable cannot be started', async () => {
    await expect(run('/path/that/does/not/exist/wt-test', [], process.cwd())).rejects.toThrow()
  })

  it('runs interactive commands with inherited terminal streams', async () => {
    await expect(run(process.execPath, ['-e', ''], process.cwd(), process.env, true)).resolves.toBe('')
  })
})
