import { describe, expect, it } from 'vitest'
import { emptyHook, updateProgress } from './progress-state.js'

const label = 'Running worktree.after_create hook (inline script)'
const initial = { steps: [], hook: emptyHook }

describe('progress state', () => {
  it('keeps carriage-return output across chunks and records hook failure', () => {
    const started = updateProgress(initial, { status: 'started', label })
    const first = updateProgress(started, {
      status: 'log',
      label,
      stream: 'stdout',
      text: '0%\r',
    })
    expect(first.hook.tail).toBe('0%')
    const next = updateProgress(first, {
      status: 'log',
      label,
      stream: 'stdout',
      text: '99%\r',
    })
    const failed = updateProgress(next, { status: 'failed', label })
    expect(failed.hook).toMatchObject({ label: 'Failed worktree.after_create hook (inline script)', active: false, tail: '' })
    expect(failed.hook.lines).toEqual([
      { stream: 'stdout', text: '99%' },
    ])
  })

  it('keeps stdout and stderr separate and retains recent lines', () => {
    const started = updateProgress(initial, { status: 'started', label })
    const lines = Array.from({ length: 501 }, (_, index) => `line ${index}\n`).join('')
    const received = updateProgress(started, {
      status: 'log',
      label,
      stream: 'stdout',
      text: `${lines}pending`,
    })
    const warned = updateProgress(received, {
      status: 'log',
      label,
      stream: 'stderr',
      text: 'warning\r\nlast',
    })
    const complete = updateProgress(warned, { status: 'completed', label })
    expect(complete.hook.lines).toHaveLength(500)
    expect(complete.hook.lines.slice(-3)).toEqual([
      { stream: 'stdout', text: 'pending' },
      { stream: 'stderr', text: 'warning' },
      { stream: 'stderr', text: 'last' },
    ])
    const next = updateProgress(complete, { status: 'started', label: 'Running source.after_create hook (script.sh)' })
    expect(next.hook.lines.at(-1)?.text).toContain('source.after_create')
  })
})
