import { describe, expect, it, vi } from 'vitest'
import { hookLabel, outputReporter, runStep } from './progress.js'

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
