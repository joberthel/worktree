import type { ConfirmationHandler } from '../operations/confirmation.js'
import { PassThrough } from 'node:stream'
import { render } from 'ink'
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { OperationView } from './operation-view.js'

describe('operation terminal UI', () => {
  it('handles input, confirmation, and streamed progress without starting a second operation', async () => {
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
    const interrupt = vi.fn()
    const answer = vi.fn()
    const label = 'Running worktree.after_create hook (inline script)'
    const start = vi.fn((report, confirm: ConfirmationHandler) => {
      report({ status: 'started', label })
      report({
        status: 'log',
        label,
        stream: 'stdout',
        text: 'pending log',
      })
      void confirm({
        title: 'Remove topic?',
        action: 'Remove',
        details: [],
        note: 'Its volumes will be removed.',
      }).then(answer)
    })
    const instance = render(<OperationView label="Removing" start={start} interrupt={interrupt} />, {
      stdin,
      stdout,
      stderr: stdout,
      exitOnCtrlC: false,
      debug: true,
      patchConsole: false,
    })
    try {
      await vi.waitFor(() => expect(screen).toContain('Remove topic?'))
      stdin.write('\u0003')
      await vi.waitFor(() => expect(interrupt).toHaveBeenCalledOnce())
      stdin.write('\r')
      await vi.waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith(false))
      await vi.waitFor(() => expect(screen).toContain('pending log'))
      expect(start).toHaveBeenCalledOnce()
    }
    finally {
      instance.unmount()
      stdin.end()
      stdout.end()
    }
  })
})
