import type { ConfirmationHandler } from '../operations/confirmation.js'
import type { ProgressReporter } from '../operations/progress.js'
import { PassThrough } from 'node:stream'
import { render } from 'ink'
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OperationView } from './operation-view.js'

type Start = (report: ProgressReporter, confirm: ConfirmationHandler) => void

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0))
    cleanup()
})

/** Renders the view on a terminal with a raw-mode stdin and returns the latest frame. */
function mount(start: Start, interrupt = vi.fn()) {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: vi.fn(),
    ref: vi.fn(),
    unref: vi.fn(),
  })
  const stdout = Object.assign(new PassThrough(), { columns: 80, rows: 16 })
  let screen = ''
  stdout.setEncoding('utf8').on('data', (data: string) => {
    screen = data
  })
  const instance = render(<OperationView label="Removing" start={start} interrupt={interrupt} />, {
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
    screen: () => screen,
    type: (keys: string) => stdin.write(keys),
    rerender: (next: Start) => instance.rerender(<OperationView label="Removing" start={next} interrupt={interrupt} />),
  }
}

const request = {
  title: 'Remove topic?',
  action: 'Remove',
  details: [],
  note: 'Its volumes will be removed.',
}

describe('operation terminal UI', () => {
  it('handles input, confirmation, and streamed progress without starting a second operation', async () => {
    const interrupt = vi.fn()
    const answer = vi.fn()
    const label = 'Running worktree.after_create hook (inline script)'
    const start = vi.fn<Start>((report, confirm) => {
      report({ status: 'started', label })
      report({
        status: 'log',
        label,
        stream: 'stdout',
        text: 'pending log',
      })
      void confirm(request).then(answer)
    })
    const view = mount(start, interrupt)
    await vi.waitFor(() => expect(view.screen()).toContain('Remove topic?'))
    view.type('\u0003')
    await vi.waitFor(() => expect(interrupt).toHaveBeenCalledOnce())
    view.type('\r')
    await vi.waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith(false))
    await vi.waitFor(() => expect(view.screen()).toContain('pending log'))
    expect(start).toHaveBeenCalledOnce()
  })

  it('answers yes once the action is selected and goes back to the progress', async () => {
    const answer = vi.fn()
    const view = mount((report, confirm) => {
      void confirm(request).then(answer)
    })
    await vi.waitFor(() => expect(view.screen()).toContain('Remove topic?'))
    view.type('y')
    await vi.waitFor(() => expect(view.screen()).toContain('❯ Remove'))
    view.type('\r')
    await vi.waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith(true))
    await vi.waitFor(() => expect(view.screen()).toContain('Removing'))
    expect(view.screen()).not.toContain('Remove topic?')
  })

  it('keeps the running operation when it is rendered again with a new start callback', async () => {
    const start = vi.fn<Start>(report => report({ status: 'started', label: 'Stopping services' }))
    const view = mount(start)
    await vi.waitFor(() => expect(view.screen()).toContain('Stopping services'))
    const restart = vi.fn<Start>()
    view.rerender(restart)
    await vi.waitFor(() => expect(view.screen()).toContain('Stopping services'))
    expect(start).toHaveBeenCalledOnce()
    expect(restart).not.toHaveBeenCalled()
  })
})
