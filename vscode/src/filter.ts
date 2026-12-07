import type { EnvironmentStateKind } from '../../src/environment-state.js'
import type { EnvironmentNode, EnvironmentTree } from './tree.js'
import * as vscode from 'vscode'
import { stateIcon } from './environments.js'

/** The states the view can be filtered by, in the order the picker offers them. */
export const filterStates = [
  'running',
  'stopped',
  'finished',
  'busy',
  'failed',
  'missing',
] as const satisfies readonly EnvironmentStateKind[]

export type FilterState = typeof filterStates[number]

/** The context key that is true while a filter hides environments, so the title bar of the view offers Clear Filter. */
export const filteredKey = 'wt.filtered'

/** Where the workspace state keeps the filter. */
export const filterStorageKey = 'wt.stateFilter'

export const filterCommands = {
  filterByState: 'wt.filterByState',
  clearFilter: 'wt.clearFilter',
} as const

function isFilterState(value: unknown): value is FilterState {
  return filterStates.includes(value as FilterState)
}

/** The parts of `ExtensionContext.workspaceState` that the filter uses. */
export interface WorkspaceState {
  get: (key: string) => unknown
  update: (key: string, value: unknown) => Thenable<void>
}

/**
 * The states whose environments the Worktrees view shows. Without a filter,
 * it shows all of them. The workspace state keeps the filter, so each
 * workspace has its own.
 */
export class StateFilter implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>()
  /** Fires when the filter changes. */
  readonly onDidChange = this.changed.event
  private shown: readonly FilterState[]

  constructor(private readonly memento: WorkspaceState) {
    const stored = memento.get(filterStorageKey)
    this.shown = Array.isArray(stored)
      ? filterStates.filter(state => stored.includes(state))
      : []
    void this.setContext()
  }

  /** The states the view shows, or none without a filter. */
  get states(): readonly FilterState[] {
    return this.shown
  }

  /** Whether the view shows an environment in this state. With a filter, it hides those in a state the filter does not name, such as an unknown one. */
  matches(kind: EnvironmentStateKind) {
    return this.shown.length === 0 || (isFilterState(kind) && this.shown.includes(kind))
  }

  /** Shows only the environments in these states. None, or all of them, clears the filter. */
  async set(states: readonly FilterState[]) {
    const shown = states.length === filterStates.length
      ? []
      : filterStates.filter(state => states.includes(state))
    this.shown = shown
    await this.memento.update(filterStorageKey, shown.length === 0
      ? undefined
      : shown)
    await this.setContext()
    this.changed.fire()
  }

  /** What the view's description says while a filter is set, such as "Filter: running, failed". */
  get description() {
    return this.shown.length === 0
      ? undefined
      : `Filter: ${this.shown.join(', ')}`
  }

  dispose() {
    this.changed.dispose()
  }

  private async setContext() {
    await vscode.commands.executeCommand('setContext', filteredKey, this.shown.length > 0)
  }
}

interface FilterItem extends vscode.QuickPickItem {
  state: FilterState
}

/** Asks for the states to show, with those of the filter picked, and sets the filter. */
async function pickStates(filter: StateFilter) {
  const items: FilterItem[] = filterStates.map(state => ({
    label: `$(${stateIcon(state).id}) ${state}`,
    state,
    picked: filter.states.includes(state),
  }))
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Filter by State',
    placeHolder: 'Show the environments in these states',
    canPickMany: true,
  })
  if (picked === undefined)
    return
  await filter.set(picked.map(({ state }) => state))
}

/**
 * Registers Filter by State... and Clear Filter, and shows the filter in the
 * view's description. Disposing of what it returns disposes of the filter too.
 */
export function registerFilterCommands(filter: StateFilter, view: Pick<vscode.TreeView<unknown>, 'description'>): vscode.Disposable[] {
  const describe = () => {
    view.description = filter.description
  }
  describe()
  return [
    filter,
    filter.onDidChange(describe),
    vscode.commands.registerCommand(filterCommands.filterByState, async () => pickStates(filter)),
    vscode.commands.registerCommand(filterCommands.clearFilter, async () => filter.set([])),
  ]
}

/**
 * Reveals an environment in the view. When the filter hides it, the filter
 * is cleared first, because the view cannot reveal a row that it does not
 * show.
 */
export function revealer(filter: Pick<StateFilter, 'set'>, tree: Pick<EnvironmentTree, 'shows'>, view: Pick<vscode.TreeView<EnvironmentNode>, 'reveal'>) {
  return async (node: EnvironmentNode, options: { select: boolean, focus: boolean }) => {
    if (!tree.shows(node))
      await filter.set([])
    await view.reveal(node, options)
  }
}
