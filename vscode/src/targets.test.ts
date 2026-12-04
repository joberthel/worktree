import type { Environment } from './cli.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { environment, treeFor } from '../test/tree.js'
import { commands, fake, QuickPickItemKind, resetFake } from '../test/vscode.js'
import { ApplicableCommands, applicableCommands, applicableCommandsKey, appliesTo, chooseEnvironment } from './targets.js'

const login = environment()
const cart = environment({
  name: 'fix/cart',
  branch: 'fix/cart',
  path: '/code/worktrees/fix--cart',
  dockerStatus: 'stopped',
  url: null,
})
const post = environment({
  name: 'post',
  branch: 'main',
  path: '/code/worktrees/post',
  url: 'https://post.orb.local',
})

/** A tree over the repositories shop and blog, with the window in `folders`. */
async function workspace(shop: Environment[], blog: Environment[] = [], folders: string[] = []) {
  const results: Record<string, Environment[]> = { '/code/shop': shop }
  if (blog.length > 0)
    results['/code/blog'] = blog
  return treeFor(results, folders)
}

/** The labels and descriptions of the picker, with the repository of each separator. */
function shown() {
  return fake.quickPicks[0].items.map(item => (item as { kind?: QuickPickItemKind }).kind === QuickPickItemKind.Separator
    ? `--- ${item.label}`
    : `${item.label} | ${item.description}`)
}

beforeEach(() => {
  resetFake()
})

describe('which commands apply', () => {
  it('follows the context value of an environment', () => {
    const running = 'environment.running.path.url.current'
    expect(appliesTo('wt.stop', running)).toBe(true)
    expect(appliesTo('wt.start', running)).toBe(false)
    expect(appliesTo('wt.openInNewWindow', running)).toBe(false)
    expect(appliesTo('wt.openInNewWindow', 'environment.running.path')).toBe(true)
    expect(appliesTo('wt.reset', 'environment.busy.path.operating')).toBe(false)
    expect(appliesTo('wt.unlock', 'environment.busy.path')).toBe(true)
    expect(appliesTo('wt.refresh', running)).toBe(false)
  })

  it('lists the commands that apply to at least one environment', () => {
    expect(applicableCommands([])).toEqual([])
    expect(applicableCommands(['environment.busy.current.operating'])).toEqual(['wt.reveal', 'wt.showDetails'])
    expect(applicableCommands(['environment.stopped', 'environment.busy'])).toEqual([
      'wt.start',
      'wt.reveal',
      'wt.showLogs',
      'wt.runComposeCommand',
      'wt.showDetails',
      'wt.reset',
      'wt.remove',
      'wt.unlock',
    ])
  })
})

describe('chooseEnvironment', () => {
  it('offers the environments a command applies to, with the state and the one of this window first', async () => {
    const { tree } = await workspace([cart, login, post], [], ['/code/worktrees/feature--login'])
    fake.pick = ({ items }) => items[0]
    const chosen = await chooseEnvironment(tree, 'wt.restart')
    expect(chosen?.environment.name).toBe('feature/login')
    expect(shown()).toEqual([
      '$(circle-filled) feature/login | running · this window',
      '$(circle-filled) post | running · main · post.orb.local',
    ])
    expect(fake.quickPicks[0].options).toEqual({ placeHolder: 'Select an environment', matchOnDescription: true })
  })

  it('groups the environments by repository, with that of this window first', async () => {
    const { tree } = await workspace([login], [cart, post], ['/code/worktrees/post'])
    await chooseEnvironment(tree, 'wt.showDetails')
    expect(shown()).toEqual([
      '--- blog',
      '$(circle-filled) post | running · main · this window',
      '$(circle-outline) fix/cart | stopped',
      '--- shop',
      '$(circle-filled) feature/login | running · feature--login.orb.local',
    ])
  })

  it('keeps the order of the view without an environment of this window', async () => {
    const { tree } = await workspace([login], [cart])
    await chooseEnvironment(tree, 'wt.showDetails')
    expect(shown()).toEqual([
      '--- shop',
      '$(circle-filled) feature/login | running · feature--login.orb.local',
      '--- blog',
      '$(circle-outline) fix/cart | stopped',
    ])
  })

  it('escapes icons in names and branches', async () => {
    const { tree } = await workspace([
      environment({ name: '$(zap)', branch: '$(bug)', url: null }),
      cart,
    ])
    await chooseEnvironment(tree, 'wt.showDetails')
    expect(shown()[0]).toBe('$(circle-filled) \\$(zap) | running · \\$(bug)')
  })

  it('takes the only environment that fits without asking', async () => {
    const { tree } = await workspace([login, cart])
    expect((await chooseEnvironment(tree, 'wt.stop'))?.environment.name).toBe('feature/login')
    expect(fake.quickPicks).toEqual([])
  })

  it('resolves with nothing when the picker is closed', async () => {
    const { tree } = await workspace([login, post])
    expect(await chooseEnvironment(tree, 'wt.stop')).toBeUndefined()
    expect(fake.quickPicks).toHaveLength(1)
  })

  it('says so instead of asking when no environment fits', async () => {
    const { tree } = await workspace([cart])
    expect(await chooseEnvironment(tree, 'wt.stop')).toBeUndefined()
    expect(fake.quickPicks).toEqual([])
    expect(fake.messages).toEqual([
      { severity: 'information', message: 'No environment fits this command.', items: [] },
    ])
  })
})

describe('applicableCommands', () => {
  it('sets the context key from the environments, and again only when the commands change', async () => {
    const { tree, store, operations } = await workspace([cart])
    const executeCommand = vi.spyOn(commands, 'executeCommand')
    const applicable = new ApplicableCommands(tree)
    expect(fake.contexts.get(applicableCommandsKey)).toBe('wt.start wt.openInNewWindow wt.openInCurrentWindow wt.openTerminal wt.openInIntegratedTerminal wt.revealInFinder wt.revealInFileExplorer wt.openContainingFolder wt.copyPath wt.reveal wt.showLogs wt.runComposeCommand wt.showDetails wt.reset wt.remove')
    await store.refresh()
    expect(executeCommand).toHaveBeenCalledTimes(1)
    operations.set('fix/cart', 'starting')
    expect(fake.contexts.get(applicableCommandsKey)).toBe('wt.openInNewWindow wt.openInCurrentWindow wt.openTerminal wt.openInIntegratedTerminal wt.revealInFinder wt.revealInFileExplorer wt.openContainingFolder wt.copyPath wt.reveal wt.showDetails')
    applicable.dispose()
    operations.set('fix/cart', undefined)
    expect(executeCommand).toHaveBeenCalledTimes(2)
  })
})
