import type { Mock } from 'vitest'
import { renderToString } from 'ink'
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationPrompt } from './confirmation-prompt.js'

const hooks = vi.hoisted((): { input: Mock, columns: number | undefined } => ({
  input: vi.fn(),
  columns: 80,
}))
vi.mock('ink', async original => ({
  ...await original<typeof import('ink')>(),
  useInput: hooks.input,
  useStdin: () => ({ isRawModeSupported: true }),
  useStdout: () => ({
    stdout: { columns: hooks.columns },
  }),
}))

beforeEach(() => {
  hooks.input.mockClear()
  hooks.columns = 80
})

function fixture(columns?: number) {
  const confirm = vi.fn()
  const cancel = vi.fn()
  const output = renderToString(
    <ConfirmationPrompt
      request={{
        title: 'Remove feature?',
        action: 'Remove',
        note: 'Volume data will be lost.',
        details: [
          { label: 'Directory', value: '/feature' },
        ],
      }}
      onConfirm={confirm}
      onCancel={cancel}
    />,
    { columns },
  )
  const input = hooks.input.mock.lastCall?.[0] as (character: string, key: Record<string, boolean>) => void
  return { confirm, cancel, input, output }
}

describe('confirmation prompt', () => {
  it('shows the affected path and defaults to cancel', () => {
    const { confirm, cancel, input, output } = fixture()
    expect(output).toContain('Remove feature?')
    expect(output).toContain('/feature')
    input('', { return: true })
    expect(cancel).toHaveBeenCalledOnce()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('ignores modified keys and requires Enter after selecting remove', () => {
    const { confirm, cancel, input } = fixture()
    input('y', { ctrl: true })
    input('y', { meta: true })
    input('', { return: true })
    expect(cancel).toHaveBeenCalledOnce()
    expect(confirm).not.toHaveBeenCalled()
    input('y', {})
    expect(confirm).not.toHaveBeenCalled()
    input('', { return: true })
    expect(confirm).toHaveBeenCalledOnce()
  })

  it('uses the latest choice when navigation and Enter arrive together', () => {
    const { confirm, cancel, input } = fixture()
    input('', { rightArrow: true })
    input('', { leftArrow: true })
    input('', { return: true })
    expect(confirm).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
  })
})

describe('confirmation prompt keys', () => {
  it('cancels with n or Escape even after selecting the action', () => {
    const { confirm, cancel, input } = fixture()
    input('y', {})
    input('N', {})
    input('', { escape: true })
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('selects with h and l and toggles with Tab', () => {
    const { confirm, cancel, input } = fixture()
    input('l', {})
    input('', { return: true })
    expect(confirm).toHaveBeenCalledOnce()
    input('h', {})
    input('', { return: true })
    expect(cancel).toHaveBeenCalledOnce()
    input('', { tab: true })
    input('', { return: true })
    expect(confirm).toHaveBeenCalledTimes(2)
    input('', { tab: true })
    input('', { return: true })
    expect(cancel).toHaveBeenCalledTimes(2)
  })

  it('ignores other keys', () => {
    const { confirm, cancel, input } = fixture()
    input('x', {})
    input('', { upArrow: true })
    expect(confirm).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    input('', { return: true })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('caps the box at 100 columns and assumes 80 when the terminal width is unknown', () => {
    const border = (output: string) => output.split('\n')[0]
    hooks.columns = 120
    expect(border(fixture(120).output)).toHaveLength(100)
    hooks.columns = undefined
    expect(border(fixture(120).output)).toHaveLength(80)
  })
})
