import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cloneLabel, hookLabel, outputReporter, reportNote, runStep, withProgress } from './progress.js'

describe('notes', () => {
  afterEach(() => vi.restoreAllMocks())

  it('shows a note as a finished step of the current operation', async () => {
    const report = vi.fn()
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    await withProgress(report, async () => {
      await Promise.resolve()
      reportNote('Took over a lock')
    })
    expect(report.mock.calls).toEqual([
      [
        { label: 'Took over a lock', status: 'started' },
      ],
      [
        { label: 'Took over a lock', status: 'completed' },
      ],
    ])
    expect(stderr).not.toHaveBeenCalled()
  })

  it('prints a note on stderr outside an operation', () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    reportNote('Took over a lock')
    expect(stderr).toHaveBeenCalledExactlyOnceWith('Took over a lock\n')
  })
})

describe('operation progress reporting', () => {
  it('reports when an operation starts and completes', async () => {
    const report = vi.fn()
    await expect(runStep(report, 'Starting services', async () => 'ready')).resolves.toBe('ready')
    expect(report.mock.calls).toEqual([
      [
        { label: 'Starting services', status: 'started' },
      ],
      [
        { label: 'Starting services', status: 'completed' },
      ],
    ])
  })

  it('reports a failed step and rethrows its error', async () => {
    const report = vi.fn()
    await expect(runStep(report, 'Running worktree.before_create hook (inline script)', async () => {
      throw new Error('script failed')
    })).rejects.toThrow('script failed')
    expect(report.mock.calls.at(-1)?.[0]).toEqual({
      label: 'Running worktree.before_create hook (inline script)',
      status: 'failed',
    })
  })

  it('runs without a progress reporter', async () => {
    await expect(runStep(undefined, 'Quiet operation', async () => true)).resolves.toBe(true)
  })

  it('names executable and inline hooks in progress messages', () => {
    expect(hookLabel('worktree.before_create', 'scripts/before.sh')).toBe('Running worktree.before_create hook (scripts/before.sh)')
    expect(hookLabel('worktree.after_create', { script: 'echo ready' })).toBe('Running worktree.after_create hook (inline script)')
    expect(hookLabel('source.after_create', 'scripts/notify.sh')).toBe('Running source.after_create hook (scripts/notify.sh)')
  })

  it('tells whether live writes can reach a volume clone', () => {
    expect(cloneLabel('Cloning fresh Docker volumes', false)).toBe('Cloning fresh Docker volumes (live writes may cause inconsistent data)')
    expect(cloneLabel('Cloning fresh Docker volumes', true)).toBe('Cloning fresh Docker volumes (source containers paused)')
  })

  it('forwards hook output through progress and omits the handler without a reporter', () => {
    const report = vi.fn()
    const output = outputReporter(report, 'Running worktree.before_create hook (inline script)')
    output?.('warning\n', 'stderr')
    expect(report).toHaveBeenCalledWith({
      label: 'Running worktree.before_create hook (inline script)',
      status: 'log',
      text: 'warning\n',
      stream: 'stderr',
    })
    expect(outputReporter(undefined, 'Running worktree.before_create hook (inline script)')).toBeUndefined()
  })
})
