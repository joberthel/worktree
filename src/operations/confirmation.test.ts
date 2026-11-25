import { describe, expect, it } from 'vitest'
import { detailRows, formatConfirmation } from './confirmation.js'

describe('confirmation requests', () => {
  it('aligns detail labels to the longest label', () => {
    expect(detailRows([
      { label: 'Directory', value: '/repo/feature' },
      { label: 'Compose project', value: 'wt-repo-feature' },
    ])).toEqual([
      { label: 'Directory      ', value: '/repo/feature' },
      { label: 'Compose project', value: 'wt-repo-feature' },
    ])
    expect(detailRows([])).toEqual([])
  })

  it('formats a plain-text prompt that defaults to no', () => {
    expect(formatConfirmation({
      title: 'Remove worktree feature?',
      details: [
        { label: 'Directory', value: '/repo/feature' },
        { label: 'Volumes', value: 'none' },
      ],
      note: 'Uncommitted changes will be lost.',
      action: 'Remove',
    })).toBe('Remove worktree feature?\n  Directory  /repo/feature\n  Volumes    none\nUncommitted changes will be lost.\nRemove? [y/N] ')
  })
})
