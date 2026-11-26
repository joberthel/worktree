import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { run, withOperationSignal } from './process.js'

describe('subprocess runner', () => {
  it('passes arguments without shell interpolation and captures output', async () => {
    await expect(run(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', 'a; b'], process.cwd()))
      .resolves
      .toBe('a; b')
  })

  it('streams captured stdout and stderr to a callback while preserving stdout output', async () => {
    const output: Array<{ chunk: string, stream: 'stdout' | 'stderr' }> = []
    await expect(run(process.execPath, ['-e', 'process.stdout.write("hook output\\n"); process.stderr.write("hook warning\\n")'], process.cwd(), {
      onOutput: (chunk, stream) => output.push({ chunk, stream }),
    }))
      .resolves
      .toBe('hook output')
    expect(output).toEqual(expect.arrayContaining([
      { chunk: 'hook output\n', stream: 'stdout' },
      { chunk: 'hook warning\n', stream: 'stderr' },
    ]))
  })

  it('rejects nonzero child exits with a useful command error', async () => {
    await expect(run(process.execPath, ['-e', 'process.stderr.write("bad"); process.exit(7)'], process.cwd()))
      .rejects
      .toThrow(/failed \(7\): bad/)
  })

  it.each(['SIGINT', 'SIGTERM'] as const)('forwards %s and reports a signaled child', async (signal) => {
    const controller = new AbortController()
    const interrupted = Object.assign(new Error('cancelled'), { signal })
    const child = withOperationSignal(controller.signal, async () => run(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], process.cwd()))
    controller.abort(interrupted)
    await expect(child).rejects.toBe(interrupted)
  })

  it('does not wait for pipes inherited by a background job', async () => {
    await expect(run('/bin/sh', ['-c', 'sleep 2 & printf done'], process.cwd())).resolves.toBe('done')
  }, 1000)

  it('limits the time spent waiting for a child', async () => {
    await expect(run('/bin/sh', ['-c', 'sleep 10'], process.cwd(), { timeout: 25 })).rejects.toThrow('timed out')
  })

  it('rejects when the requested executable cannot be started', async () => {
    await expect(run('/path/that/does/not/exist/wt-test', [], process.cwd())).rejects.toThrow()
  })

  it('runs interactive commands with inherited terminal streams', async () => {
    await expect(run(process.execPath, ['-e', ''], process.cwd(), { inherit: true })).resolves.toBe('')
  })
})
