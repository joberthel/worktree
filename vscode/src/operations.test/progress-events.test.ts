import { beforeEach, describe, expect, it } from 'vitest'
import { setup, stop } from '../../test/runner.js'
import { fake, resetFake } from '../../test/vscode.js'
import { isHookStep, progressEvent } from '../operations.js'

beforeEach(() => {
  resetFake()
})

const hook = 'Running worktree.after_create hook (inline script)'

/** A line that wt prints on stderr with `WT_PROGRESS=json`. */
function line(event: object) {
  return `${JSON.stringify(event)}\n`
}

describe('progressEvent', () => {
  it('reads the events of wt, and leaves other lines as text', () => {
    expect(progressEvent('{"label":"Cloning","status":"started"}')).toEqual({ status: 'started', label: 'Cloning' })
    expect(progressEvent('{"label":"Cloning","status":"log","text":"x\\n","stream":"stdout"}')).toEqual({ status: 'log', label: 'Cloning', text: 'x\n' })
    for (const text of [
      '✗ It failed.',
      '{ not json',
      '{"label":1,"status":"started"}',
      '{"label":"a","status":"log"}',
      '{"label":"a","status":"other"}',
    ])
      expect(progressEvent(text)).toBeUndefined()
  })

  it('tells the steps that run hooks', () => {
    expect(isHookStep(hook)).toBe(true)
    expect(isHookStep('Running source.before_create hook (scripts/prepare.sh)')).toBe(true)
    expect(isHookStep('Running custom/plugin worktree.after_create hook (inline script)')).toBe(true)
    expect(isHookStep('Starting Docker Compose services')).toBe(false)
  })
})

describe('progress notification with progress events', () => {
  it('keeps showing a hook while it prints, shows the output of other steps, and writes all of it to the output', async () => {
    const { operations, processes, log } = setup()
    const running = operations.run(stop())
    const child = processes[0]
    child.progress(line({ label: 'Starting Docker Compose services', status: 'started' }))
    child.progress(line({
      label: 'Starting Docker Compose services',
      status: 'log',
      text: ' Container app-1  Star',
      stream: 'stderr',
    }))
    child.progress(line({
      label: 'Starting Docker Compose services',
      status: 'log',
      text: 'ted\n',
      stream: 'stderr',
    }))
    child.progress(line({ label: 'Starting Docker Compose services', status: 'completed' }))
    child.progress(line({ label: hook, status: 'started' }))
    child.progress(line({
      label: hook,
      status: 'log',
      text: 'Installing\nnpm ERR! missing',
      stream: 'stdout',
    }))
    child.progress(line({ label: hook, status: 'failed' }))
    child.progress('✗ The hook failed.\n')
    child.exit(1, '')
    await expect(running).resolves.toMatchObject({
      status: 'failed',
      error: { message: '✗ The hook failed.' },
    })
    expect(fake.progress[0].messages).toEqual([
      'Starting Docker Compose services',
      'Container app-1  Started',
      hook,
      '✗ The hook failed.',
    ])
    expect(log.lines.slice(1, 6)).toEqual([
      'info Starting Docker Compose services',
      'info  Container app-1  Started',
      `info ${hook}`,
      'info Installing',
      'info npm ERR! missing',
    ])
  })
})
