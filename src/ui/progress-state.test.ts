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

  it('keeps blank lines and closes a hook whose output ended with a newline', () => {
    const started = updateProgress(initial, { status: 'started', label })
    const received = updateProgress(started, {
      status: 'log',
      label,
      stream: 'stdout',
      text: 'first\n\nlast\n',
    })
    expect(received.hook.tail).toBe('')
    const complete = updateProgress(received, { status: 'completed', label })
    expect(complete.hook.lines.map(line => line.text)).toEqual(['first', '', 'last'])
  })
})

describe('progress state across hooks', () => {
  it('collects output that arrives before any hook started without a separator', () => {
    const received = updateProgress(initial, {
      status: 'log',
      label,
      stream: 'stdout',
      text: 'early\n',
    })
    expect(received.hook).toMatchObject({
      label,
      active: true,
      lines: [
        { text: 'early', stream: 'stdout' },
      ],
    })
  })

  it.each([
    [
      'an unfinished line',
      'partial',
      ['partial'],
    ],
    [
      'a finished line',
      'done\n',
      ['done'],
    ],
  ])('separates output logged under a new hook label after %s', (_case, text, previous) => {
    const other = 'Running source.after_create hook (script.sh)'
    const first = updateProgress(updateProgress(initial, { status: 'started', label }), {
      status: 'log',
      label,
      stream: 'stdout',
      text,
    })
    const next = updateProgress(first, {
      status: 'log',
      label: other,
      stream: 'stdout',
      text: 'next\n',
    })
    expect(next.hook.label).toBe(other)
    expect(next.hook.lines.map(line => line.text)).toEqual([...previous, `--- ${other} ---`, 'next'])
  })

  it('keeps an unfinished line when the next hook starts', () => {
    const first = updateProgress(updateProgress(initial, { status: 'started', label }), {
      status: 'log',
      label,
      stream: 'stdout',
      text: 'partial',
    })
    const next = updateProgress(first, { status: 'started', label: 'Running source.after_create hook (script.sh)' })
    expect(next.hook).toMatchObject({ active: true, tail: '' })
    expect(next.hook.lines.map(line => line.text)).toEqual(['partial', '--- source.after_create hook (script.sh) ---'])
  })
})

describe('progress state of other steps', () => {
  it('tracks other steps without touching the hook output', () => {
    const hooked = updateProgress(updateProgress(initial, { status: 'started', label }), {
      status: 'log',
      label,
      stream: 'stdout',
      text: 'output\n',
    })
    const started = updateProgress(hooked, { status: 'started', label: 'Starting services' })
    expect(started.current).toBe('Starting services')
    expect(started.hook).toBe(hooked.hook)
    const complete = updateProgress(started, { status: 'completed', label: 'Starting services' })
    expect(complete.current).toBeUndefined()
    expect(complete.hook).toBe(hooked.hook)
    const failed = updateProgress(complete, { status: 'failed', label: 'Cleaning up' })
    expect(failed.current).toBeUndefined()
    expect(failed.steps).toEqual([
      { status: 'completed', label: 'Starting services' },
      { status: 'failed', label: 'Cleaning up' },
    ])
  })
})
