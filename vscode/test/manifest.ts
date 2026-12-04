import type { Environment } from '../src/cli.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { presentEnvironment } from '../src/environments.js'
import { applicableCommands } from '../src/targets.js'

/*
 * The menus of package.json, and a way to evaluate their when clauses with
 * the context values that the rows get from presentEnvironment.
 */

export interface MenuItem {
  command: string
  when?: string
  group?: string
}

export interface Manifest {
  activationEvents: string[]
  contributes: {
    commands: Array<{ command: string, title: string }>
    menus: Record<string, MenuItem[]>
    viewsWelcome: Array<{ contents: string, when: string }>
  }
}

export const manifest = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')) as Manifest
export const { commands, menus } = manifest.contributes

export type Context = Record<string, string | boolean | undefined>

/**
 * Evaluates one term of a when clause: `false`, a key, `key == value`,
 * `key =~ /regex/`, `!key`, or `!(…)` of one of them. These are all the forms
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
  const not = /^!([\w.]+)$/.exec(term)
  if (not !== null)
    return context[not[1]] !== true
  if (term === 'false')
    return false
  if (/^[\w.]+$/.test(term))
    return context[term] === true
  throw new Error(`Unsupported when clause: ${term}`)
}

/** Evaluates a when clause whose terms are joined by `&&`. */
export function holds(when: string | undefined, context: Context) {
  return when === undefined || when.split(' && ').every(term => holdsTerm(term, context))
}

export function titleOf(command: string) {
  return commands.find(candidate => candidate.command === command)?.title
}

export function environment(overrides: Partial<Environment> = {}): Environment {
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

export const macOS: Context = {
  remoteName: '',
  isMac: true,
  isWindows: false,
  isLinux: false,
}

/** The `[group, order]` of a menu item, such as `['1_open', 2]` for `1_open@2`. */
export function position({ group = '' }: MenuItem): [string, number] {
  const [name, order = '0'] = group.split('@')
  return [
    name,
    Number(order),
  ]
}

export function byPosition(a: MenuItem, b: MenuItem) {
  const [groupA, orderA] = position(a)
  const [groupB, orderB] = position(b)
  return groupA.localeCompare(groupB) || orderA - orderB
}

/** The titles of the menu items of a row with this context value, by group. */
export function rowMenu(contextValue: string, platform: Context = macOS) {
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

/** An environment of the workspace, which this window has open or not, and what this window does to it. */
export interface Listed {
  environment: Environment
  current?: boolean
  activity?: string
}

/** The titles of the commands the Command Palette offers for a workspace with these environments. */
export function palette(environments: Listed[], platform: Context = macOS) {
  const context: Context = {
    ...platform,
    'wt.applicableCommands': applicableCommands(environments.map(({ environment, current = false, activity }) => presentEnvironment(environment, current, activity).contextValue)).join(' '),
  }
  return commands
    .filter(({ command }) => menus.commandPalette.filter(item => item.command === command).every(item => holds(item.when, context)))
    .map(({ title }) => title)
}

/** The environment of this window, as the only one of the workspace. */
export function here(overrides: Partial<Environment> = {}, activity?: string): Listed[] {
  return [
    {
      environment: environment(overrides),
      current: true,
      activity,
    },
  ]
}
