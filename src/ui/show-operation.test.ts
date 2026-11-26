import type { ReactElement } from 'react'
import type { ConfirmationHandler } from '../operations/confirmation.js'
import type { ProgressReporter } from '../operations/progress.js'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { showOperation } from './show-operation.js'

const render = vi.hoisted(() => vi.fn())
vi.mock('ink', async original => ({
  ...await original<typeof import('ink')>(),
  render,
}))

describe('redirected command progress', () => {
  afterEach(() => vi.restoreAllMocks())

  it('routes progress and hook output to stderr without opening a terminal UI', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const interrupt = vi.fn()
    const result = await showOperation('Preparing', async (report, confirm) => {
      expect(confirm).toBeUndefined()
      report({ label: 'Starting', status: 'started' })
      report({
        label: 'Starting',
        status: 'log',
        text: 'child output\n',
        stream: 'stdout',
      })
      report({ label: 'Starting', status: 'completed' })
      return 'Ready'
    }, interrupt)
    expect(result).toBe('Ready')
    expect(stderr.mock.calls).toEqual([
      ['Starting\n'],
      ['child output\n'],
    ])
    expect(interrupt).not.toHaveBeenCalled()
  })
})

describe('interactive command progress', () => {
  it('renders on stderr and unmounts the interface after confirmation finishes', async () => {
    const streams = [process.stdout, process.stderr, process.stdin]
    const descriptors = streams.map(stream => Object.getOwnPropertyDescriptor(stream, 'isTTY'))
    const unmount = vi.fn()
    const waitUntilRenderFlush = vi.fn().mockResolvedValue(undefined)
    const confirm = vi.fn().mockResolvedValue(true)
    render.mockImplementation((view: ReactElement<{ start: (report: ProgressReporter, confirm: ConfirmationHandler) => void }>) => {
      view.props.start(vi.fn(), confirm)
      return {
        waitUntilRenderFlush,
        unmount,
        waitUntilExit: vi.fn().mockResolvedValue(undefined),
      }
    })
    try {
      for (const stream of streams)
        Object.defineProperty(stream, 'isTTY', { configurable: true, value: true })
      const result = await showOperation('Preparing', async (_report, ask) => ask?.({
        title: 'Confirm?',
        action: 'Continue',
        details: [],
        note: '',
      }), vi.fn())
      expect(result).toBe(true)
      expect(render).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        stdout: process.stderr,
        stdin: process.stdin,
        exitOnCtrlC: false,
      }))
      expect(waitUntilRenderFlush).toHaveBeenCalledOnce()
      expect(unmount).toHaveBeenCalledOnce()
    }
    finally {
      for (const [index, stream] of streams.entries()) {
        const descriptor = descriptors[index]
        if (descriptor)
          Object.defineProperty(stream, 'isTTY', descriptor)
        else
          Reflect.deleteProperty(stream, 'isTTY')
      }
    }
  })
})
