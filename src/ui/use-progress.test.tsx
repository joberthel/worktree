import { PassThrough } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { render } from 'ink'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useProgress } from './use-progress.js'

const label = 'Running worktree.after_create hook (setup.sh)'

const cleanups: (() => void)[] = []
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout'],
  })
})
afterEach(() => {
  for (const cleanup of cleanups.splice(0))
    cleanup()
  vi.useRealTimers()
})

/** Renders a component that uses the hook and exposes its latest result. */
function mount() {
  let latest: ReturnType<typeof useProgress> | undefined
  function Probe() {
    latest = useProgress()
    return null
  }
  const stdin = new PassThrough()
  const stdout = Object.assign(new PassThrough(), { columns: 80 })
  const instance = render(<Probe />, {
    stdin,
    stdout,
    stderr: stdout,
    exitOnCtrlC: false,
    debug: true,
    patchConsole: false,
  })
  cleanups.push(() => {
    instance.unmount()
    stdin.end()
    stdout.end()
  })
  const current = () => latest!
  return {
    report: (...args: Parameters<ReturnType<typeof useProgress>['report']>) => current().report(...args),
    progress: () => current().progress,
    unmount: () => instance.unmount(),
  }
}

describe('useProgress', () => {
  it('batches hook output and applies it after a short delay', async () => {
    const probe = mount()
    probe.report({
      status: 'log',
      label,
      stream: 'stdout',
      text: 'first\n',
    })
    probe.report({
      status: 'log',
      label,
      stream: 'stdout',
      text: 'second\n',
    })
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(79)
    await setImmediate()
    expect(probe.progress().hook.lines).toEqual([])
    vi.advanceTimersByTime(1)
    await vi.waitFor(() => expect(probe.progress().hook.lines.map(line => line.text)).toEqual(['first', 'second']))
  })

  it('applies pending output before a step event', async () => {
    const probe = mount()
    probe.report({ status: 'started', label })
    probe.report({
      status: 'log',
      label,
      stream: 'stdout',
      text: 'done\n',
    })
    probe.report({ status: 'completed', label })
    expect(vi.getTimerCount()).toBe(0)
    await vi.waitFor(() => expect(probe.progress().steps).toEqual([
      { status: 'completed', label },
    ]))
    expect(probe.progress().hook).toMatchObject({
      active: false,
      label: 'Completed worktree.after_create hook (setup.sh)',
      lines: [
        { text: 'done', stream: 'stdout' },
      ],
    })
  })

  it('drops the pending flush when the component unmounts', () => {
    const probe = mount()
    probe.report({
      status: 'log',
      label,
      stream: 'stdout',
      text: 'late\n',
    })
    expect(vi.getTimerCount()).toBe(1)
    probe.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
