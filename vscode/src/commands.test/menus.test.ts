import type { Environment } from '../cli.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { presentEnvironment } from '../environments.js'

/*
 * The menus of package.json, checked against the context values that the
 * rows get from presentEnvironment.
 */

interface MenuItem {
  command: string
  when?: string
  group?: string
}

interface Manifest {
  activationEvents: string[]
  contributes: {
    commands: Array<{ command: string, title: string }>
    menus: Record<string, MenuItem[]>
  }
}

const manifest = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as Manifest
const { commands, menus } = manifest.contributes

type Context = Record<string, string | boolean | undefined>

/**
 * Evaluates one term of a when clause: `false`, a key, `key == value`,
 * `key =~ /regex/`, or `!(…)` of one of them. These are all the forms
 * package.json uses; the test fails on any other.
 */
function holdsTerm(term: string, context: Context): boolean {
  const negated = /^!\((.+)\)$/.exec(term)
  if (negated !== null)
    return !holdsTerm(negated[1], context)
  const matches = /^([\w.]+) =~ \/(.+)\/$/.exec(term)
  if (matches !== null) {
    const value = context[matches[1]]
    return typeof value === 'string' && new RegExp(matches[2]).test(value)
  }
  const equals = /^([\w.]+) == (.+)$/.exec(term)
  if (equals !== null) {
    return context[equals[1]] === (equals[2] === '\'\''
      ? ''
      : equals[2])
  }
  if (term === 'false')
    return false
  if (/^[\w.]+$/.test(term))
    return context[term] === true
  throw new Error(`Unsupported when clause: ${term}`)
}

/** Evaluates a when clause whose terms are joined by `&&`. */
function holds(when: string | undefined, context: Context) {
  return when === undefined || when.split(' && ').every(term => holdsTerm(term, context))
}

function titleOf(command: string) {
  return commands.find(candidate => candidate.command === command)?.title
}

function environment(overrides: Partial<Environment> = {}): Environment {
  return {
    name: 'feature/login',
    branch: 'feature/login',
    path: '/code/worktrees/feature--login',
    status: 'ready',
    dockerStatus: 'running',
    projectName: 'wt-1a2b3c-feature--login',
    url: 'https://feature--login.orb.local',
    ...overrides,
  }
}

const macOS: Context = {
  remoteName: '',
  isMac: true,
  isWindows: false,
  isLinux: false,
}

/** The `[group, order]` of a menu item, such as `['1_open', 2]` for `1_open@2`. */
function position({ group = '' }: MenuItem): [string, number] {
  const [name, order = '0'] = group.split('@')
  return [
    name,
    Number(order),
  ]
}

function byPosition(a: MenuItem, b: MenuItem) {
  const [groupA, orderA] = position(a)
  const [groupB, orderB] = position(b)
  return groupA.localeCompare(groupB) || orderA - orderB
}

/** The titles of the menu items of a row with this context value, by group. */
function rowMenu(contextValue: string, platform: Context = macOS) {
  const context: Context = { view: 'wt.environments', viewItem: contextValue, ...platform }
  const groups: Record<string, Array<string | undefined>> = {}
  for (const item of menus['view/item/context'].filter(candidate => holds(candidate.when, context)).sort(byPosition)) {
    const [group] = position(item)
    groups[group] = [
      ...(groups[group] ?? []),
      titleOf(item.command),
    ]
  }
  return groups
}

/** The inline actions of an environment row, in their order. */
function inlineActions(overrides: Partial<Environment>, current = false, activity?: string) {
  return rowMenu(presentEnvironment(environment(overrides), current, activity).contextValue).inline ?? []
}

/** The titles of the commands the Command Palette offers while this window has the given environment, or none. */
function palette(current: Environment | undefined, platform: Context = macOS, activity?: string) {
  const context: Context = {
    ...platform,
    'wt.currentEnvironment': current === undefined
      ? undefined
      : presentEnvironment(current, true, activity).contextValue,
  }
  return commands
    .filter(({ command }) => menus.commandPalette.filter(item => item.command === command).every(item => holds(item.when, context)))
    .map(({ title }) => title)
}

describe('inline actions of an environment', () => {
  it.each([
    [
      'a running environment of this window',
      {},
      true,
      ['Open URL', 'Open Terminal in Worktree', 'Stop'],
    ],
    [
      'a running environment of another window',
      {},
      false,
      ['Open URL', 'Open in New Window', 'Stop'],
    ],
    [
      'a running environment without a URL',
      { dockerStatus: 'running (1 exited)', url: null },
      false,
      ['Open in New Window', 'Stop'],
    ],
    [
      'a stopped environment',
      { dockerStatus: 'stopped', url: null },
      false,
      ['Open in New Window', 'Start'],
    ],
    [
      'a finished environment',
      { dockerStatus: 'finished' },
      false,
      ['Open in New Window', 'Start'],
    ],
    [
      'an environment without containers',
      { dockerStatus: 'missing' },
      false,
      ['Open in New Window', 'Start'],
    ],
    [
      'a stopped environment of this window',
      { dockerStatus: 'stopped' },
      true,
      ['Open Terminal in Worktree', 'Start'],
    ],
    [
      'a stopped environment without a path',
      { dockerStatus: 'stopped', path: null },
      false,
      ['Start'],
    ],
    [
      'a failed environment',
      { status: 'failed', dockerStatus: 'missing' },
      false,
      [],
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

describe('command palette', () => {
  it('offers only Refresh Worktrees while the window has no environment', () => {
    expect(palette(undefined)).toEqual(['Refresh Worktrees'])
  })

  it('offers the commands that can act on the running environment of this window', () => {
    expect(palette(environment())).toEqual([
      'Refresh Worktrees',
      'Stop',
      'Restart',
      'Open Terminal in Worktree',
      'Reveal in Finder',
      'Copy Path',
      'Open URL',
    ])
  })

  it('offers Start for a stopped environment, and nothing that changes a busy one', () => {
    expect(palette(environment({ dockerStatus: 'stopped' }), { ...macOS, isMac: false, isLinux: true })).toEqual([
      'Refresh Worktrees',
      'Start',
      'Open Terminal in Worktree',
      'Open Containing Folder',
      'Copy Path',
    ])
    expect(palette(environment(), { ...macOS, remoteName: 'wsl' }, 'stopping')).toEqual(['Refresh Worktrees', 'Open Terminal in Worktree', 'Copy Path'])
  })
})

describe('manifest', () => {
  it('declares every command that a menu uses', () => {
    const declared = new Set(commands.map(({ command }) => command))
    for (const item of Object.values(menus).flat())
      expect(declared).toContain(item.command)
  })

  it('activates when VS Code has started, so the status bar shows the environment of the window', () => {
    expect(manifest.activationEvents).toEqual(['onStartupFinished'])
  })
})
