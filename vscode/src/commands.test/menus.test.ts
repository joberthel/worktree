import type { Context } from '../../test/manifest.js'
import type { Environment } from '../cli.js'
import { describe, expect, it } from 'vitest'
import { byPosition, commands, environment, here, holds, macOS, manifest, menus, palette, rowMenu, titleOf } from '../../test/manifest.js'
import { container, mainCheckout } from '../../test/tree.js'
import { presentContainer } from '../details.js'
import { presentEnvironment } from '../environments.js'
import { presentMain } from '../main-checkout.js'

/* The menus of package.json, checked against the context values that the rows get from presentEnvironment. */

/** The inline actions of an environment row, in their order. */
function inlineActions(overrides: Partial<Environment>, current = false, activity?: string) {
  return rowMenu(presentEnvironment(environment(overrides), current, activity).contextValue).inline ?? []
}

describe('inline actions of an environment', () => {
  it.each([
    [
      'a running environment of this window',
      {},
      true,
      ['Open URL', 'Open in Integrated Terminal', 'Stop'],
    ],
    [
      'a running environment of another window',
      {},
      false,
      [
        'Open URL',
        'Open in New Window',
        'Open in Integrated Terminal',
        'Stop',
      ],
    ],
    [
      'a running environment without a URL',
      { dockerStatus: 'running (1 exited)', url: null },
      false,
      ['Open in New Window', 'Open in Integrated Terminal', 'Stop'],
    ],
    [
      'a stopped environment',
      { dockerStatus: 'stopped', url: null },
      false,
      [
        'Open in New Window',
        'Open in Integrated Terminal',
        'Start',
        'Remove',
      ],
    ],
    [
      'a finished environment',
      { dockerStatus: 'finished' },
      false,
      [
        'Open in New Window',
        'Open in Integrated Terminal',
        'Start',
        'Remove',
      ],
    ],
    [
      'an environment without containers',
      { dockerStatus: 'missing' },
      false,
      [
        'Open in New Window',
        'Open in Integrated Terminal',
        'Start',
        'Remove',
      ],
    ],
    [
      'a stopped environment of this window',
      { dockerStatus: 'stopped' },
      true,
      ['Open in Integrated Terminal', 'Start', 'Remove'],
    ],
    [
      'a stopped environment without a path',
      { dockerStatus: 'stopped', path: null },
      false,
      ['Start', 'Remove'],
    ],
    [
      'a failed environment',
      { status: 'failed', dockerStatus: 'missing' },
      false,
      ['Reset', 'Remove'],
    ],
    [
      'an environment that is being created',
      { status: 'creating', dockerStatus: 'missing' },
      true,
      [],
    ],
    [
      'an environment in an unknown state',
      { dockerStatus: 'paused' },
      false,
      [],
    ],
  ])('of %s', (_case, overrides, current, actions) => {
    expect(inlineActions(overrides, current)).toEqual(actions)
  })

  it('are left out while this window runs an operation on the environment', () => {
    expect(inlineActions({}, true, 'stopping')).toEqual([])
  })
})

describe('context menu of an environment', () => {
  it('groups the open actions and Start of a stopped environment as in the mockup', () => {
    expect(rowMenu(presentEnvironment(environment({ dockerStatus: 'stopped', url: null }), false).contextValue)).toMatchObject({
      '1_open': [
        'Open in New Window',
        'Open in Current Window',
        'Open in Integrated Terminal',
        'Reveal in Finder',
        'Copy Path',
      ],
      '2_lifecycle': ['Start'],
    })
  })

  it('offers Stop and Restart and Open URL for a running environment, and no window actions for the one of this window', () => {
    expect(rowMenu(presentEnvironment(environment(), true).contextValue, { ...macOS, isMac: false, isLinux: true })).toMatchObject({
      '1_open': [
        'Open in Integrated Terminal',
        'Open Containing Folder',
        'Copy Path',
        'Open URL',
      ],
      '2_lifecycle': ['Stop', 'Restart'],
    })
  })

  it('names the reveal action as Windows does, and leaves it out in a remote window', () => {
    const { contextValue } = presentEnvironment(environment(), false)
    expect(rowMenu(contextValue, { ...macOS, isMac: false, isWindows: true })['1_open']).toContain('Reveal in File Explorer')
    expect(rowMenu(contextValue, { ...macOS, remoteName: 'ssh-remote' })['1_open']).toEqual([
      'Open in New Window',
      'Open in Current Window',
      'Open in Integrated Terminal',
      'Copy Path',
      'Open URL',
    ])
  })

  it('keeps the open actions and leaves out the lifecycle of failed and busy environments', () => {
    for (const contextValue of [
      presentEnvironment(environment({ status: 'failed' }), false).contextValue,
      presentEnvironment(environment(), false, 'restarting').contextValue,
    ]) {
      const menu = rowMenu(contextValue)
      expect(menu['1_open']).toEqual([
        'Open in New Window',
        'Open in Current Window',
        'Open in Integrated Terminal',
        'Reveal in Finder',
        'Copy Path',
      ])
      expect(menu['2_lifecycle']).toBeUndefined()
    }
  })

  it('has no open actions without a path', () => {
    const menu = rowMenu(presentEnvironment(environment({ path: null, dockerStatus: 'stopped' }), false).contextValue)
    expect(menu['1_open']).toBeUndefined()
    expect(menu['2_lifecycle']).toEqual(['Start'])
  })
})

describe('inspect commands of an environment', () => {
  it.each([
    [
      'a running environment',
      {},
      [
        'Show Logs...',
        'Open Shell in Service...',
        'Run Compose Command...',
        'Show Details',
      ],
    ],
    [
      'a stopped environment, as in the mockup',
      { dockerStatus: 'stopped' },
      ['Show Logs...', 'Run Compose Command...', 'Show Details'],
    ],
    [
      'a finished environment',
      { dockerStatus: 'finished' },
      ['Show Logs...', 'Run Compose Command...', 'Show Details'],
    ],
    [
      'a failed environment, whose containers can tell why',
      { status: 'failed' },
      ['Show Logs...', 'Run Compose Command...', 'Show Details'],
    ],
    [
      'an environment without containers',
      { dockerStatus: 'missing' },
      ['Run Compose Command...', 'Show Details'],
    ],
    [
      'an environment that is being created',
      { status: 'creating', dockerStatus: 'missing' },
      ['Show Details'],
    ],
    [
      'an environment in an unknown state',
      { dockerStatus: 'paused' },
      ['Show Details'],
    ],
  ])('fit %s', (_case, overrides, inspect) => {
    expect(rowMenu(presentEnvironment(environment(overrides), false).contextValue)['3_inspect']).toEqual(inspect)
  })

  it('leave only Show Details while this window runs an operation on the environment', () => {
    expect(rowMenu(presentEnvironment(environment(), true, 'restarting').contextValue)['3_inspect']).toEqual(['Show Details'])
  })
})

describe('menus of the main checkout', () => {
  /** The menu of the row of the main checkout, from the context value that presentMain gives it. */
  function mainMenu(dockerStatus: string, current = false, activity?: string) {
    return rowMenu(presentMain(mainCheckout({ dockerStatus }), current, activity).contextValue)
  }

  it('offers the actions of a running environment, without Open URL, Show Details, Reset, and Remove', () => {
    expect(mainMenu('running')).toEqual({
      'inline': ['Open in New Window', 'Open in Integrated Terminal', 'Stop'],
      '1_open': [
        'Open in New Window',
        'Open in Current Window',
        'Open in Integrated Terminal',
        'Reveal in Finder',
        'Copy Path',
      ],
      '2_lifecycle': ['Stop', 'Restart'],
      '3_inspect': ['Show Logs...', 'Open Shell in Service...', 'Run Compose Command...'],
    })
  })

  it('offers Start for a stopped project and for none yet, and no window actions when this window has it open', () => {
    expect(mainMenu('stopped', true)).toEqual({
      'inline': ['Open in Integrated Terminal', 'Start'],
      '1_open': ['Open in Integrated Terminal', 'Reveal in Finder', 'Copy Path'],
      '2_lifecycle': ['Start'],
      '3_inspect': ['Show Logs...', 'Run Compose Command...'],
    })
    expect(mainMenu('missing').inline).toEqual(['Open in New Window', 'Open in Integrated Terminal', 'Start'])
    expect(mainMenu('missing')['3_inspect']).toEqual(['Run Compose Command...'])
  })

  it('offers no Start when wt found several projects, and only the open actions while this window runs an operation on it', () => {
    for (const menu of [
      mainMenu('unknown'),
      mainMenu('running', false, 'starting'),
    ]) {
      expect(menu.inline).toBeUndefined()
      expect(menu['2_lifecycle']).toBeUndefined()
      expect(menu['3_inspect']).toBeUndefined()
      expect(menu['1_open']).toContain('Copy Path')
    }
  })
})

describe('actions of a service', () => {
  /** The menu of a service row, from the context value that presentContainer gives it. */
  function serviceMenu(overrides: Parameters<typeof container>[0], untargeted = false) {
    return rowMenu(presentContainer(container(overrides), 'app', untargeted).contextValue)
  }

  it('shows the logs of any service and opens a shell in a running one, after Open URL as in the mockup', () => {
    expect(serviceMenu({})).toEqual({
      'inline': ['Open URL', 'Show Logs', 'Open Shell'],
      '1_open': ['Open URL'],
      '3_inspect': ['Show Logs', 'Open Shell'],
    })
    expect(serviceMenu({ urls: [] })).toEqual({
      'inline': ['Show Logs', 'Open Shell'],
      '3_inspect': ['Show Logs', 'Open Shell'],
    })
  })

  it('opens no shell in a container that does not run', () => {
    for (const state of [
      'exited',
      'created',
      'paused',
      'restarting',
      'dead',
    ]) {
      expect(serviceMenu({ state, urls: [] })).toEqual({
        'inline': ['Show Logs'],
        '3_inspect': ['Show Logs'],
      })
    }
  })

  it('offers neither for a container that Compose cannot reach, such as a one-off container', () => {
    expect(serviceMenu({}, true)).toEqual({
      'inline': ['Open URL'],
      '1_open': ['Open URL'],
    })
    expect(serviceMenu({ urls: [] }, true)).toEqual({})
  })
})

describe('destructive commands of an environment', () => {
  it('offer Reset and Remove last, in their own group, as in the mockup', () => {
    const menu = rowMenu(presentEnvironment(environment(), false).contextValue)
    expect(Object.keys(menu).filter(group => group !== 'inline').at(-1)).toBe('4_destructive')
    expect(menu['4_destructive']).toEqual(['Reset', 'Remove'])
    expect(menu.inline).not.toContain('Reset')
  })

  it('offer Unlock too for an environment that wt shows as busy, such as one whose wt create was killed', () => {
    expect(rowMenu(presentEnvironment(environment({ status: 'creating', dockerStatus: 'missing' }), false).contextValue)['4_destructive']).toEqual(['Reset', 'Remove', 'Unlock'])
    expect(palette(here({ status: 'removing' })).slice(-3)).toEqual(['Reset', 'Remove', 'Unlock'])
  })

  it('are left out while this window runs an operation on the environment', () => {
    expect(rowMenu(presentEnvironment(environment(), true, 'resetting').contextValue)['4_destructive']).toBeUndefined()
    expect(rowMenu(presentEnvironment(environment({ status: 'failed' }), false, 'removing').contextValue).inline).toBeUndefined()
  })
})

describe('create environment', () => {
  /** The titles of the title bar of the view, in their order. */
  function viewTitle(context: Context) {
    return menus['view/title']
      .filter(item => holds(item.when, { view: 'wt.environments', ...context }))
      .sort(byPosition)
      .map(item => titleOf(item.command))
  }

  function inPalette(context: Context) {
    return palette([], {
      ...macOS,
      ...context,
    }).includes('Create Environment...')
  }

  it('comes first in the title bar of the view and in the Command Palette while the workspace has a repository', () => {
    expect(viewTitle({ 'wt.cli': 'ready', 'wt.repositories': '1' })).toEqual(['Create Environment...', 'Filter by State...', 'Refresh Worktrees'])
    expect(viewTitle({ 'wt.cli': 'ready', 'wt.repositories': '0' })).toEqual(['Refresh Worktrees'])
    expect(viewTitle({ 'wt.cli': 'missing', 'wt.repositories': '1' })).toEqual(['Refresh Worktrees'])
    expect(inPalette({ 'wt.cli': 'ready', 'wt.repositories': '2' })).toBe(true)
    expect(inPalette({ 'wt.cli': 'ready', 'wt.repositories': '0' })).toBe(false)
    expect(inPalette({ 'wt.cli': 'outdated', 'wt.repositories': '1' })).toBe(false)
  })

  it('is an action of a repository row', () => {
    expect(rowMenu('repository')).toEqual({
      'inline': ['Create Environment...'],
      '1_create': ['Create Environment...'],
    })
  })
})

describe('manifest', () => {
  it('declares every command that a menu uses', () => {
    const declared = new Set(commands.map(({ command }) => command))
    for (const item of Object.values(menus).flat())
      expect(declared).toContain(item.command)
  })

  it('activates when VS Code has started, so the status bar shows the environment of the window, or earlier for a details editor that VS Code restores', () => {
    expect(manifest.activationEvents).toEqual(['onStartupFinished', 'onFileSystem:wt-info'])
  })

  it('ends a title with three dots exactly when a picker or an input box follows', () => {
    const asks = new Set([
      'wt.quickPick',
      'wt.filterByState',
      'wt.showLogs',
      'wt.openShell',
      'wt.runComposeCommand',
      'wt.createEnvironment',
    ])
    for (const { command, title } of commands) {
      expect([
        command,
        title.endsWith('...'),
      ]).toEqual([
        command,
        asks.has(command),
      ])
    }
    expect(commands.filter(({ title }) => title.includes('…'))).toEqual([])
  })
})
