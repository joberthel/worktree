import type { HookLogLine, HookLogState } from './progress-state.js'
import { PassThrough } from 'node:stream'
import { render } from 'ink'
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HookLogPanel } from './hook-log-panel.js'
import { emptyHook } from './progress-state.js'

const keys = {
  up: '\u001B[A',
  down: '\u001B[B',
  pageUp: '\u001B[5~',
  pageDown: '\u001B[6~',
  home: '\u001B[H',
  end: '\u001B[F',
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0))
    cleanup()
})

function output(count: number, prefix = 'line'): HookLogLine[] {
  return Array.from({ length: count }, (_, index) => ({ text: `${prefix}-${index}`, stream: 'stdout' }))
}

function hook(overrides: Partial<HookLogState>): HookLogState {
  return {
    ...emptyHook,
    label: 'Running worktree.after_create hook (setup.sh)',
    active: true,
    ...overrides,
  }
}

/** Renders the panel on a terminal with a raw-mode stdin and returns the latest frame. */
function mount(state: HookLogState, size: { columns?: number, rows?: number } = { columns: 80, rows: 10 }) {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: vi.fn(),
    ref: vi.fn(),
    unref: vi.fn(),
  })
  const stdout = Object.assign(new PassThrough(), size)
  let frame = ''
  stdout.setEncoding('utf8').on('data', (data: string) => {
    frame = data
  })
  const instance = render(<HookLogPanel hook={state} />, {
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
  return {
    frame: () => frame,
    rows: () => frame.split('\n'),
    press: (key: string) => stdin.write(key),
    update: (next: HookLogState) => instance.rerender(<HookLogPanel hook={next} />),
    shows: async (text: string) => vi.waitFor(() => expect(frame).toContain(text)),
  }
}

describe('hook log panel', () => {
  it('waits for output of a running hook', async () => {
    const panel = mount(hook({}))
    await panel.shows('Waiting for hook output…')
    expect(panel.frame()).toContain('worktree.after_create hook (setup.sh)')
    expect(panel.frame()).not.toContain('Running worktree')
    expect(panel.frame()).toContain('running')
    expect(panel.frame()).toContain('No output yet')
    expect(panel.frame()).not.toContain('to scroll')
  })

  it('reports a completed hook that printed nothing', async () => {
    const panel = mount(hook({ label: 'Completed worktree.after_create hook (setup.sh)', active: false }))
    await panel.shows('Hook finished without output.')
    expect(panel.frame()).toContain('finished')
    expect(panel.frame()).not.toContain('Completed worktree')
  })

  it('shows the unfinished last line and keeps blank lines', async () => {
    const panel = mount(hook({
      lines: [
        { text: 'first', stream: 'stdout' },
        { text: '', stream: 'stdout' },
      ],
      tail: 'partial',
      tailStream: 'stderr',
    }))
    await panel.shows('Lines 1–3 of 3')
    const rows = panel.rows()
    const first = rows.findIndex(row => row.includes('first'))
    expect(rows[first + 2]).toContain('partial')
  })

  it('falls back to a standard terminal size when the output has no dimensions', async () => {
    const panel = mount(hook({
      lines: output(13),
    }), {})
    await panel.shows('Lines 2–13 of 13')
    expect(panel.frame()).not.toContain('line-0')
    expect(panel.rows()[0]).toHaveLength(80)
  })
})

describe('hook log panel scrolling', () => {
  it('scrolls through the output with the arrow, page, home and end keys', async () => {
    const panel = mount(hook({
      lines: output(10),
    }))
    await panel.shows('Lines 7–10 of 10 · ↑/↓ or PgUp/PgDn to scroll')
    expect(panel.frame()).not.toContain('line-5')
    const steps: [string, string][] = [
      [keys.up, 'Lines 6–9 of'],
      [keys.up, 'Lines 5–8 of'],
      [keys.down, 'Lines 6–9 of'],
      [keys.down, 'Lines 7–10 of'],
      [keys.pageUp, 'Lines 3–6 of'],
      [keys.pageUp, 'Lines 1–4 of'],
      [keys.pageDown, 'Lines 5–8 of'],
      [keys.pageDown, 'Lines 7–10 of'],
      [keys.home, 'Lines 1–4 of'],
      ['x', 'Lines 1–4 of'],
      [keys.down, 'Lines 2–5 of'],
      [keys.end, 'Lines 7–10 of'],
    ]
    for (const [key, label] of steps) {
      panel.press(key)
      await panel.shows(label)
    }
    expect(panel.frame()).toContain('line-9')
    expect(panel.frame()).not.toContain('line-5')
  })

  it('follows new output at the end but keeps a scrolled position', async () => {
    const panel = mount(hook({
      lines: output(10),
    }))
    await panel.shows('Lines 7–10 of 10')
    panel.update(hook({
      lines: output(12),
    }))
    await panel.shows('Lines 9–12 of 12')
    panel.press(keys.home)
    await panel.shows('Lines 1–4 of 12')
    panel.update(hook({
      lines: output(14),
    }))
    await panel.shows('Lines 1–4 of 14')
  })
})
