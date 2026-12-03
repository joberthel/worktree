import type { EnvironmentStore } from './store.js'
import type { EnvironmentTree } from './tree.js'
import * as vscode from 'vscode'
import { itemCommands } from './commands.js'
import { environmentTooltip, presentEnvironment, presentStatus, shownState } from './environments.js'
import { renderTooltip } from './markdown.js'

/** The context key that holds the context value of this window's environment, for the Command Palette. */
export const currentEnvironmentKey = 'wt.currentEnvironment'

/** Places the item right of the problems, which have priority 50, as in the mockup. */
export const statusPriority = 49

/**
 * Shows the environment this window has open in the status bar: the icon of
 * its state, its name, and the host of its URL when there is room. The
 * tooltip has the details of `wt ls` with links, and a click reveals the
 * environment in the Worktrees view. The item is hidden while the window has
 * no environment. The `wt.currentEnvironment` context key holds the
 * environment's context value, so that the Command Palette offers the
 * commands that can act on it.
 */
export class EnvironmentStatus implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem
  private readonly subscription: { dispose: () => unknown }
  /** The value of the context key, once it has been set. */
  private context?: { value: string | undefined }
  /** Counts the updates, so that a `wt info` that answers after a newer update is left out. */
  private generation = 0

  constructor(
    private readonly tree: Pick<EnvironmentTree, 'current' | 'activity' | 'onDidChangeTreeData'>,
    private readonly store: Pick<EnvironmentStore, 'info'>,
  ) {
    this.item = vscode.window.createStatusBarItem('wt.environment', vscode.StatusBarAlignment.Left, statusPriority)
    this.item.name = 'wt Environment'
    this.item.command = { command: itemCommands.reveal, title: 'Reveal in Worktrees View' }
    this.subscription = tree.onDidChangeTreeData(() => this.update())
    this.update()
  }

  dispose() {
    this.generation++
    this.subscription.dispose()
    this.item.dispose()
  }

  /**
   * Shows the environment of this window. When its setup failed, the tooltip
   * also gets what `wt info` reports, so that it says why. The store keeps
   * that answer for the tree, which asks for it when the environment is
   * expanded or hovered.
   */
  private update() {
    const generation = ++this.generation
    const node = this.tree.current()
    if (node === undefined) {
      this.item.hide()
      this.setContext(undefined)
      return
    }
    const { repository, environment } = node
    const activity = this.tree.activity(node)
    const presentation = presentStatus(environment, activity)
    this.item.text = presentation.text
    this.item.accessibilityInformation = { label: presentation.accessibilityLabel }
    this.item.tooltip = renderTooltip(environmentTooltip(environment, undefined, activity))
    this.item.show()
    this.setContext(presentEnvironment(environment, true, activity).contextValue)
    if (shownState(environment, activity).kind !== 'failed')
      return
    void this.store.info(repository, environment.name).then((info) => {
      if (generation === this.generation)
        this.item.tooltip = renderTooltip(environmentTooltip(environment, info, activity))
    })
  }

  private setContext(value: string | undefined) {
    if (this.context !== undefined && this.context.value === value)
      return
    this.context = { value }
    void vscode.commands.executeCommand('setContext', currentEnvironmentKey, value)
  }
}
