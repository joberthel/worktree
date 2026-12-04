import type { FakeQuickPick } from '../test/vscode.js'
import type { EnvironmentNode } from './tree.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { environment, treeFor } from '../test/tree.js'
import { commands, EventEmitter, fake, FakeMemento, resetFake } from '../test/vscode.js'
import { allFilteredKey, filterCommands, filteredKey, filterStorageKey, registerFilterCommands, revealer, StateFilter } from './filter.js'
import { EnvironmentTree } from './tree.js'

let memento: FakeMemento

beforeEach(() => {
  resetFake()
  memento = new FakeMemento()
})

describe('stateFilter', () => {
  it('shows every state without a filter', () => {
    const filter = new StateFilter(memento)
    expect(filter.states).toEqual([])
    expect(filter.active).toBe(false)
    expect(filter.matches('unknown')).toBe(true)
    expect(filter.description).toBeUndefined()
    expect(fake.contexts.get(filteredKey)).toBe(false)
  })

  it('restores the filter of the workspace, and leaves out states it does not know', () => {
    memento.values.set(filterStorageKey, ['failed', 'paused', 'running'])
    const filter = new StateFilter(memento)
    expect(filter.states).toEqual(['running', 'failed'])
    expect(filter.active).toBe(true)
    expect(filter.matches('running')).toBe(true)
    expect(filter.matches('stopped')).toBe(false)
    expect(filter.matches('unknown')).toBe(false)
    expect(filter.description).toBe('Filter: running, failed')
    expect(fake.contexts.get(filteredKey)).toBe(true)
  })

  it('ignores a stored value that is not a list', () => {
    memento.values.set(filterStorageKey, 'running')
    expect(new StateFilter(memento).states).toEqual([])
  })

  it('keeps a new filter in the workspace state, and clears it with none or all states', async () => {
    const filter = new StateFilter(memento)
    let changes = 0
    filter.onDidChange(() => changes++)
    await filter.set(['busy', 'stopped'])
    expect(filter.states).toEqual(['stopped', 'busy'])
    expect(memento.values.get(filterStorageKey)).toEqual(['stopped', 'busy'])
    expect(fake.contexts.get(filteredKey)).toBe(true)
    await filter.set([
      'running',
      'stopped',
      'finished',
      'busy',
      'failed',
      'missing',
    ])
    expect(filter.states).toEqual([])
    expect(memento.values.has(filterStorageKey)).toBe(false)
    expect(fake.contexts.get(filteredKey)).toBe(false)
    await filter.set(['failed'])
    await filter.set([])
    expect(filter.states).toEqual([])
    expect(changes).toBe(4)
    filter.dispose()
  })
})

describe('filter commands', () => {
  function setup() {
    const filter = new StateFilter(memento)
    const view = { description: undefined as string | undefined }
    registerFilterCommands(filter, view, {
      shows: () => true,
      filtersAll: () => false,
      onDidChangeTreeData: new EventEmitter<undefined>().event,
    })
    return { filter, view }
  }

  it('asks for the states with those of the filter picked, and shows the filter in the view description', async () => {
    const { filter, view } = setup()
    await filter.set(['failed'])
    expect(view.description).toBe('Filter: failed')
    fake.pick = ({ items }: FakeQuickPick) => items.filter(({ label }) => label.endsWith('running') || label.endsWith('failed'))
    await fake.commands.get(filterCommands.filterByState)?.()
    expect(fake.quickPicks[0]).toEqual({
      items: [
        { label: '$(circle-filled) running', state: 'running', picked: false },
        { label: '$(circle-outline) stopped', state: 'stopped', picked: false },
        { label: '$(pass) finished', state: 'finished', picked: false },
        { label: '$(loading~spin) busy', state: 'busy', picked: false },
        { label: '$(error) failed', state: 'failed', picked: true },
        { label: '$(warning) missing', state: 'missing', picked: false },
      ],
      options: {
        title: 'Filter by State',
        placeHolder: 'Show the environments in these states',
        canPickMany: true,
      },
    })
    expect(filter.states).toEqual(['running', 'failed'])
    expect(view.description).toBe('Filter: running, failed')
  })

  it('keeps the filter when the picker is closed', async () => {
    const { filter } = setup()
    await filter.set(['failed'])
    await fake.commands.get(filterCommands.filterByState)?.()
    expect(filter.states).toEqual(['failed'])
  })

  it('clears the filter', async () => {
    memento.values.set(filterStorageKey, ['running'])
    const { filter, view } = setup()
    expect(view.description).toBe('Filter: running')
    await fake.commands.get(filterCommands.clearFilter)?.()
    expect(filter.states).toEqual([])
    expect(view.description).toBeUndefined()
  })
})

describe('a filtered tree', () => {
  it('shows only the environments in the states of the filter, counting an operation of this window as busy', async () => {
    const { store, operations } = await treeFor({
      '/code/shop': [
        environment(),
        environment({ name: 'fix/cart', dockerStatus: 'stopped' }),
      ],
    })
    const filter = new StateFilter(memento)
    const tree = new EnvironmentTree(store, () => [], operations, filter)
    const names = async () => (await tree.getChildren() as EnvironmentNode[]).map(({ environment }) => environment.name)
    let changes = 0
    tree.onDidChangeTreeData(() => changes++)
    expect(await names()).toEqual(['feature/login', 'fix/cart'])
    await filter.set(['stopped'])
    expect(changes).toBe(1)
    expect(await names()).toEqual(['fix/cart'])
    operations.set('fix/cart', 'starting')
    expect(await names()).toEqual([])
    expect(tree.environments().map(({ environment }) => environment.name)).toEqual(['feature/login', 'fix/cart'])
    tree.dispose()
  })
})

describe('a filtered workspace', () => {
  const login = environment()
  const cart = environment({ name: 'fix/cart', dockerStatus: 'stopped' })

  async function workspace(results: Parameters<typeof treeFor>[0]) {
    const { store, operations } = await treeFor(results)
    const filter = new StateFilter(memento)
    const tree = new EnvironmentTree(store, () => [], operations, filter)
    return { store, filter, tree }
  }

  it('hides the repositories whose environments the filter hides, unless wt ls failed', async () => {
    const { filter, tree } = await workspace({
      '/code/shop': [login],
      '/code/blog': [cart],
      '/code/docs': new Error('wt ls failed'),
    })
    await filter.set(['running'])
    expect((await tree.getChildren()).map(node => node.kind === 'repository' && node.state.repository.name)).toEqual(['shop', 'docs'])
    expect(tree.filtersAll()).toBe(false)
  })

  it('knows when the filter hides every environment, once wt has listed them', async () => {
    const { store, filter, tree } = await workspace({
      '/code/shop': [login],
      '/code/blog': [],
    })
    expect(tree.filtersAll()).toBe(false)
    await filter.set(['failed'])
    expect(await tree.getChildren()).toEqual([])
    expect(tree.filtersAll()).toBe(true)
    store.setRepositories([
      ...store.list().map(({ repository }) => repository),
      {
        ...store.list()[0].repository,
        commonDir: '/code/new/.git',
        name: 'new',
      },
    ])
    expect(tree.filtersAll()).toBe(false)
  })

  it('sets the context key of the welcome view only when it changes', async () => {
    const { filter, tree } = await workspace({
      '/code/shop': [login],
    })
    const executeCommand = vi.spyOn(commands, 'executeCommand')
    registerFilterCommands(filter, { description: undefined }, tree)
    expect(fake.contexts.get(allFilteredKey)).toBe(false)
    await filter.set(['failed'])
    expect(fake.contexts.get(allFilteredKey)).toBe(true)
    await filter.set(['stopped'])
    expect(executeCommand.mock.calls.filter(([, key]) => key === allFilteredKey)).toHaveLength(2)
    executeCommand.mockRestore()
  })

  it('clears the filter before it reveals an environment that the filter hides', async () => {
    const { filter, tree } = await workspace({
      '/code/shop': [login, cart],
    })
    const view = {
      reveal: vi.fn(async () => {}),
    }
    const reveal = revealer(filter, tree, view)
    const [shown, hidden] = tree.environments()
    await filter.set(['running'])
    await reveal(shown, { select: true, focus: true })
    expect(filter.states).toEqual(['running'])
    await reveal(hidden, { select: true, focus: false })
    expect(filter.states).toEqual([])
    expect(view.reveal.mock.calls).toEqual([
      [
        shown,
        { select: true, focus: true },
      ],
      [
        hidden,
        { select: true, focus: false },
      ],
    ])
  })
})
