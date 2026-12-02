import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentSignal, ProcessFailure, run, withOperationSignal, withoutOperationSignal } from './process.js'

const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (ttyDescriptor)
    Object.defineProperty(process.stdin, 'isTTY', ttyDescriptor)
  else
    Reflect.deleteProperty(process.stdin, 'isTTY')
})

function errno(code: string) {
  return Object.assign(new Error(code), { code })
}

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
})

describe('process failures and operation signals', () => {
  it('reports the exit code of a child terminated by a signal', async () => {
    const failure = await run('/bin/sh', ['-c', 'kill -TERM $$'], process.cwd()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ProcessFailure)
    expect(failure).toMatchObject({ message: '/bin/sh -c failed (SIGTERM)', exitCode: 143 })
  })

  it('falls back to a generic exit code when a failure has neither code nor signal', () => {
    expect(new ProcessFailure('git', 'status', null, null, '')).toMatchObject({ message: 'git status failed (null)', exitCode: 1, code: 'command_failed' })
  })

  it('exposes the operation signal only inside the operation', async () => {
    const controller = new AbortController()
    expect(currentSignal()).toBeUndefined()
    await withOperationSignal(controller.signal, async () => {
      expect(currentSignal()).toBe(controller.signal)
      await withoutOperationSignal(async () => {
        expect(currentSignal()).toBeUndefined()
      })
      expect(currentSignal()).toBe(controller.signal)
    })
  })

  it.each(['SIGINT', 'SIGTERM'] as const)('forwards %s and reports a signaled child', async (signal) => {
    const controller = new AbortController()
    const interrupted = Object.assign(new Error('cancelled'), { signal })
    const child = withOperationSignal(controller.signal, async () => run(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], process.cwd()))
    controller.abort(interrupted)
    await expect(child).rejects.toBe(interrupted)
  })

  it('stops the process group with SIGTERM when the abort reason names no signal', async () => {
    const controller = new AbortController()
    const kill = vi.spyOn(process, 'kill')
    const child = withOperationSignal(controller.signal, async () => run(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], process.cwd()))
    controller.abort()
    await expect(child).rejects.toBe(controller.signal.reason)
    expect(kill).toHaveBeenCalledWith(expect.any(Number), 'SIGTERM')
    expect(kill.mock.calls[0][0]).toBeLessThan(0)
  })

  it('does not signal a child that never started', async () => {
    const controller = new AbortController()
    const kill = vi.spyOn(process, 'kill')
    const child = withOperationSignal(controller.signal, async () => run('/path/that/does/not/exist/wt-test', [], process.cwd()))
    controller.abort()
    await expect(child).rejects.toMatchObject({ code: 'ENOENT' })
    expect(kill).not.toHaveBeenCalled()
  })

  it('signals the process of an interactive command instead of its group', async () => {
    const controller = new AbortController()
    const kill = vi.spyOn(process, 'kill')
    const interrupted = Object.assign(new Error('cancelled'), { signal: 'SIGTERM' })
    const child = withOperationSignal(controller.signal, async () => run(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], process.cwd(), { inherit: true }))
    controller.abort(interrupted)
    await expect(child).rejects.toBe(interrupted)
    expect(kill).toHaveBeenCalledWith(expect.any(Number), 'SIGTERM')
    expect(kill.mock.calls[0][0]).toBeGreaterThan(0)
  })

  it('leaves SIGINT to the terminal when an interactive command runs in the foreground', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true })
    const controller = new AbortController()
    const kill = vi.spyOn(process, 'kill')
    const interrupted = Object.assign(new Error('cancelled'), { signal: 'SIGINT' })
    const child = withOperationSignal(controller.signal, async () => run(process.execPath, ['-e', 'setTimeout(() => {}, 200)'], process.cwd(), { inherit: true }))
    controller.abort(interrupted)
    await expect(child).rejects.toBe(interrupted)
    expect(kill).not.toHaveBeenCalled()
  })
})

describe('subprocess runner limits', () => {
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

describe('when stopping a timed out child fails', () => {
  let directory: string
  let script: string

  afterEach(async () => rm(directory, { recursive: true, force: true }))

  async function slowScript() {
    directory = await mkdtemp(join(tmpdir(), 'wt-process-'))
    script = join(directory, 'slow.sh')
    await writeFile(script, '#!/bin/sh\nexec sleep 10\n')
    await chmod(script, 0o755)
  }

  it('ignores a process group that already exited and escalates to SIGKILL', async () => {
    await slowScript()
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
    })
    const kill = vi.spyOn(process, 'kill').mockImplementationOnce(() => {
      throw errno('ESRCH')
    })
    const outcome = run(script, [], process.cwd(), { timeout: 25 }).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(25)
    expect(kill).toHaveBeenCalledOnce()
    expect(kill).toHaveBeenLastCalledWith(expect.any(Number), 'SIGTERM')
    const group = kill.mock.calls[0][0]
    await vi.advanceTimersByTimeAsync(3000)
    expect(kill).toHaveBeenLastCalledWith(group, 'SIGKILL')
    expect(await outcome).toMatchObject({ message: `${script}  timed out after 25 ms.` })
  })

  it('surfaces unexpected errors from signalling the child', async () => {
    await slowScript()
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
    })
    const kill = vi.spyOn(process, 'kill').mockImplementationOnce(() => {
      throw errno('EPERM')
    })
    const outcome = run(script, ['--slow'], process.cwd(), { timeout: 25 }).catch((error: unknown) => error)
    expect(() => vi.advanceTimersByTime(25)).toThrow('EPERM')
    const group = kill.mock.calls[0][0]
    kill.mockRestore()
    vi.useRealTimers()
    process.kill(group, 'SIGKILL')
    expect(await outcome).toMatchObject({ message: `${script} --slow timed out after 25 ms.` })
  })
})
