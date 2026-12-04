import type { Context } from '../../test/manifest.js'
import { describe, expect, it } from 'vitest'
import { byPosition, environment, here, holds, macOS, manifest, menus, palette, titleOf } from '../../test/manifest.js'

describe('command palette', () => {
  it('offers only Refresh Worktrees while the window has no environment', () => {
    expect(palette([])).toEqual(['Refresh Worktrees'])
  })

  it('offers the commands that can act on the running environment of this window', () => {
    expect(palette(here())).toEqual([
      'Refresh Worktrees',
      'Stop',
      'Restart',
      'Open Terminal in Worktree',
      'Reveal in Finder',
      'Copy Path',
      'Reveal in Worktrees View',
      'Open URL',
      'Show Logs...',
      'Open Shell in Service...',
      'Run Compose Command...',
      'Show Details',
      'Reset',
      'Remove',
    ])
  })

  it('offers Start for a stopped environment, and nothing that changes a busy one', () => {
    expect(palette(here({ dockerStatus: 'stopped' }), { ...macOS, isMac: false, isLinux: true })).toEqual([
      'Refresh Worktrees',
      'Start',
      'Open Terminal in Worktree',
      'Open Containing Folder',
      'Copy Path',
      'Reveal in Worktrees View',
      'Show Logs...',
      'Run Compose Command...',
      'Show Details',
      'Reset',
      'Remove',
    ])
    expect(palette(here({}, 'stopping'), { ...macOS, remoteName: 'wsl' })).toEqual([
      'Refresh Worktrees',
      'Open Terminal in Worktree',
      'Copy Path',
      'Reveal in Worktrees View',
      'Show Details',
    ])
  })

  it('offers the commands that fit any environment of the workspace, and those that open another one', () => {
    expect(palette([
      {
        environment: environment({ dockerStatus: 'stopped' }),
        current: true,
      },
      {
        environment: environment({ name: 'fix/cart' }),
      },
    ])).toEqual([
      'Refresh Worktrees',
      'Start',
      'Stop',
      'Restart',
      'Open in New Window',
      'Open in Current Window',
      'Open Terminal in Worktree',
      'Reveal in Finder',
      'Copy Path',
      'Reveal in Worktrees View',
      'Open URL',
      'Show Logs...',
      'Open Shell in Service...',
      'Run Compose Command...',
      'Show Details',
      'Reset',
      'Remove',
    ])
  })

  it('offers the inspect commands that fit a failed environment, or one without containers', () => {
    expect(palette(here({ status: 'failed' })).filter(title => title?.startsWith('Show') || title?.startsWith('Run'))).toEqual(['Show Logs...', 'Run Compose Command...', 'Show Details'])
    expect(palette(here({ dockerStatus: 'missing' })).filter(title => title?.startsWith('Show') || title?.startsWith('Run'))).toEqual(['Run Compose Command...', 'Show Details'])
  })
})

describe('quick pick and filter', () => {
  const ready: Context = { ...macOS, 'wt.cli': 'ready', 'wt.repositories': '1' }

  /** The titles of the title bar of the view and of its overflow menu, by group. */
  function viewTitle(context: Context) {
    const groups: Record<string, Array<string | undefined>> = {}
    for (const item of menus['view/title'].filter(candidate => holds(candidate.when, { view: 'wt.environments', ...context })).sort(byPosition)) {
      const [group] = (item.group ?? '').split('@')
      groups[group] = [
        ...(groups[group] ?? []),
        titleOf(item.command),
      ]
    }
    return groups
  }

  it('offers the quick pick and Filter by State... in the Command Palette while the workspace has a repository, and Clear Filter while a filter is set', () => {
    expect(palette([], ready)).toEqual([
      'Refresh Worktrees',
      'Pick Action or Environment...',
      'Filter by State...',
      'Create Environment...',
    ])
    expect(palette([], { ...ready, 'wt.filtered': true })).toContain('Clear Filter')
  })

  it('offers Filter by State... in the title bar of the view while the workspace has a repository, and Clear Filter in its place while a filter is set', () => {
    expect(viewTitle(ready)).toEqual({
      navigation: ['Create Environment...', 'Filter by State...', 'Refresh Worktrees'],
    })
    expect(viewTitle({ ...ready, 'wt.repositories': '0' })).toEqual({
      navigation: ['Refresh Worktrees'],
    })
    expect(viewTitle({ ...ready, 'wt.filtered': true })).toEqual({
      '1_filter': ['Filter by State...'],
      'navigation': ['Create Environment...', 'Clear Filter', 'Refresh Worktrees'],
    })
  })

  it('offers Clear Filter in the welcome view when the filter hides every environment', () => {
    const welcome = manifest.contributes.viewsWelcome.find(({ when }) => when === 'wt.allFiltered')
    expect(welcome?.contents).toContain('[Clear Filter](command:wt.clearFilter)')
  })
})
