import { renderToString } from 'ink'
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { HookLogPanel } from './hook-log-panel.js'
import { emptyHook } from './progress-state.js'
import { ProgressView } from './progress.js'

const mocks = vi.hoisted(() => ({
  input: vi.fn(),
  raw: false,
}))
vi.mock('ink', async original => ({
  ...await original<typeof import('ink')>(),
  useInput: mocks.input,
  useStdin: () => ({ isRawModeSupported: mocks.raw }),
  useStdout: () => ({
    stdout: { columns: 80, rows: 10 },
  }),
}))

describe('progress view', () => {
  it('renders completed steps and the active step separately', () => {
    const output = renderToString(
      <ProgressView
        fallback="Preparing"
        progress={{
          steps: [
            { label: 'Running setup', status: 'completed' },
          ],
          current: 'Starting services',
          hook: emptyHook,
        }}
      />,
    )
    expect(output).toContain('✔ Completed setup')
    expect(output).toContain('Starting services')
  })

  it('drops the spinner once finished but keeps the hook output', () => {
    const progress = {
      steps: [],
      current: 'Running wt info',
      hook: {
        ...emptyHook,
        label: 'Failed worktree.after_create hook',
        lines: [
          { text: 'composer install failed', stream: 'stderr' as const },
        ],
      },
    }
    const running = renderToString(<ProgressView fallback="Running wt info" progress={progress} />)
    const finished = renderToString(<ProgressView fallback="Running wt info" progress={progress} finished />)
    expect(running).toContain('Running wt info')
    expect(finished).not.toContain('Running wt info')
    expect(finished).toContain('composer install failed')
  })

  it('fits a short terminal and disables scrolling when stdin cannot enter raw mode', () => {
    const output = renderToString(
      <HookLogPanel hook={{
        ...emptyHook,
        label: 'Failed worktree.after_create hook',
        lines: Array.from({ length: 10 }, (_, index) => ({ text: `output-${index}`, stream: 'stderr' })),
      }}
      />,
    )
    expect(output).toContain('failed')
    expect(output).toContain('output-9')
    expect(output).not.toContain('output-0')
    expect(output).not.toContain('PgUp')
    expect(mocks.input).toHaveBeenCalledWith(expect.any(Function), { isActive: false })
  })

  it('marks failed steps and shows no spinner between steps', () => {
    const output = renderToString(
      <ProgressView
        fallback="Preparing"
        progress={{
          steps: [
            { label: 'Running setup', status: 'failed' },
          ],
          hook: emptyHook,
        }}
      />,
    )
    expect(output).toContain('✘ Failed setup')
    expect(output).not.toContain('Preparing')
  })
})
