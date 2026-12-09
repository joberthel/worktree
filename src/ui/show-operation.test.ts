import type { ReactElement } from 'react'
import type { ConfirmationHandler } from '../operations/confirmation.js'
import type { ProgressReporter } from '../operations/progress.js'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reportNote } from '../operations/progress.js'
import { showOperation } from './show-operation.js'

const render = vi.hoisted(() => vi.fn())
vi.mock('ink', async original => ({
  ...await original<typeof import('ink')>(),
  render,
}))

describe('redirected command progress', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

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

  it('writes each progress event as a line of JSON with WT_PROGRESS=json', async () => {
    vi.stubEnv('WT_PROGRESS', 'json')
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    await showOperation('Preparing', async (report) => {
      report({ label: 'Running worktree.after_create hook (inline script)', status: 'started' })
      report({
        label: 'Running worktree.after_create hook (inline script)',
        status: 'log',
        text: 'child output\n',
        stream: 'stderr',
      })
      report({ label: 'Running worktree.after_create hook (inline script)', status: 'failed' })
    }, vi.fn())
    expect(stderr.mock.calls).toEqual([
      ['{"label":"Running worktree.after_create hook (inline script)","status":"started"}\n'],
      ['{"label":"Running worktree.after_create hook (inline script)","status":"log","text":"child output\\n","stream":"stderr"}\n'],
      ['{"label":"Running worktree.after_create hook (inline script)","status":"failed"}\n'],
    ])
  })

  it('shows notes of code that is not passed the reporter', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    await showOperation('Preparing', async () => reportNote('Took over a lock'), vi.fn())
    expect(stderr).toHaveBeenCalledExactlyOnceWith('Took over a lock\n')
  })
})

/** Mocks Ink's render and returns the instance methods `showOperation` calls. */
function mockInstance(confirm: ConfirmationHandler = vi.fn(), report: ProgressReporter = vi.fn()) {
  const instance = {
    waitUntilRenderFlush: vi.fn().mockResolvedValue(undefined),
    rerender: vi.fn(),
    clear: vi.fn(),
    unmount: vi.fn(),
    waitUntilExit: vi.fn().mockResolvedValue(undefined),
  }
  render.mockImplementation((view: ReactElement<{ start: (report: ProgressReporter, confirm: ConfirmationHandler) => void }>) => {
    view.props.start(report, confirm)
    return instance
  })
  return instance
}

describe('interactive command progress', () => {
  const streams = [process.stdout, process.stderr, process.stdin]
  let descriptors: (PropertyDescriptor | undefined)[]

  beforeEach(() => {
    descriptors = streams.map(stream => Object.getOwnPropertyDescriptor(stream, 'isTTY'))
    for (const stream of streams)
      Object.defineProperty(stream, 'isTTY', { configurable: true, value: true })
  })

  afterEach(() => {
    for (const [index, stream] of streams.entries()) {
      const descriptor = descriptors[index]
      if (descriptor)
        Object.defineProperty(stream, 'isTTY', descriptor)
      else
        Reflect.deleteProperty(stream, 'isTTY')
    }
  })

  it('renders on stderr, then erases the finished frame and unmounts after confirmation finishes', async () => {
    const confirm = vi.fn().mockResolvedValue(true)
    const instance = mockInstance(confirm)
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
    expect(instance.rerender).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      props: expect.objectContaining({ finished: true }),
    }))
    expect(instance.waitUntilRenderFlush).toHaveBeenCalledOnce()
    expect(instance.clear).toHaveBeenCalledOnce()
    expect(instance.unmount).toHaveBeenCalledOnce()
    const order = [
      instance.rerender,
      instance.waitUntilRenderFlush,
      instance.clear,
      instance.unmount,
    ].map(mock => mock.mock.invocationCallOrder[0])
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('reports notes of code that is not passed the reporter to the terminal UI', async () => {
    const report = vi.fn()
    mockInstance(vi.fn(), report)
    await showOperation('Removing', async () => reportNote('Took over a lock'), vi.fn())
    expect(report).toHaveBeenCalledWith({ label: 'Took over a lock', status: 'completed' })
  })

  it('keeps the finished frame on screen when a hook printed output', async () => {
    const instance = mockInstance()
    await showOperation('Creating', async (report) => {
      report({ label: 'Running worktree.after_create hook', status: 'started' })
      report({
        label: 'Running worktree.after_create hook',
        status: 'log',
        text: 'installed\n',
        stream: 'stdout',
      })
      report({ label: 'Running worktree.after_create hook', status: 'completed' })
    }, vi.fn())
    expect(instance.rerender).toHaveBeenCalledOnce()
    expect(instance.clear).not.toHaveBeenCalled()
    expect(instance.unmount).toHaveBeenCalledOnce()
  })

  it('passes a render failure on without starting the operation', async () => {
    render.mockImplementation(() => {
      throw new Error('no terminal')
    })
    const operation = vi.fn()
    await expect(showOperation('Preparing', operation, vi.fn())).rejects.toThrow('no terminal')
    expect(operation).not.toHaveBeenCalled()
  })
})
