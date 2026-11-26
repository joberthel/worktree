import { renderToString } from 'ink'
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationPrompt } from './confirmation-prompt.js'

const hooks = vi.hoisted(() => ({
  input: vi.fn(),
}))
vi.mock('ink', async original => ({
  ...await original<typeof import('ink')>(),
  useInput: hooks.input,
  useStdin: () => ({ isRawModeSupported: true }),
  useStdout: () => ({
    stdout: { columns: 80 },
  }),
}))

describe('confirmation prompt', () => {
  beforeEach(() => hooks.input.mockClear())

  function fixture() {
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
    )
    const input = hooks.input.mock.lastCall?.[0] as (character: string, key: Record<string, boolean>) => void
    return { confirm, cancel, input, output }
  }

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
