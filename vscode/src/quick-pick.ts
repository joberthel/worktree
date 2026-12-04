import type { EnvironmentStore } from './store.js'
import type { EnvironmentSource } from './targets.js'
import type { EnvironmentDescription, EnvironmentNode } from './tree.js'
import * as vscode from 'vscode'
import { itemCommands } from './commands.js'
import { listContainers } from './details.js'
import { escapeIcons } from './environments.js'
import { appliesTo, environmentItem, groupByRepository } from './targets.js'

/** The command of the status bar item and the Command Palette that opens the quick pick. */
export const quickPickCommand = 'wt.quickPick'

/** The button of an environment that opens it in a new window, as in Open Recent. */
export const newWindowButton: vscode.QuickInputButton = {
  iconPath: new vscode.ThemeIcon('empty-window'),
  tooltip: 'Open in New Window',
}

/** An item of the quick pick, and what choosing it does. */
interface Entry extends vscode.QuickPickItem {
  run?: () => Thenable<unknown>
  /** The environment of a "switch to" item, which its button opens in a new window. */
  node?: EnvironmentNode
}

/** What the quick pick needs from the rest of the extension. */
export interface QuickPickContext {
  tree: EnvironmentSource
  store: Pick<EnvironmentStore, 'info'>
}

function execute(command: string, ...args: unknown[]) {
  return async () => vscode.commands.executeCommand(command, ...args)
}

/**
 * The actions of the environment this window has open that fit its state,
 * in the order of the mockup. Each runs the command of the context menu.
 */
function actionEntries({ node, presentation }: EnvironmentDescription): Entry[] {
  const fits = (command: string) => appliesTo(command, presentation.contextValue)
  const url = node.environment.url
  const actions: Array<Entry & { command: string }> = [
    {
      command: itemCommands.openUrl,
      label: `$(globe) Open ${escapeIcons(url ?? '')}`,
    },
    { command: itemCommands.showLogs, label: '$(output) Show Logs...' },
    {
      command: itemCommands.openShell,
      label: '$(terminal) Open Shell in Service...',
      description: 'wt docker -- exec',
    },
    { command: itemCommands.restart, label: '$(debug-restart) Restart' },
    { command: itemCommands.stop, label: '$(debug-stop) Stop' },
    { command: itemCommands.start, label: '$(debug-start) Start' },
    {
      command: itemCommands.reset,
      label: '$(history) Reset',
      description: 'recopy files and refresh volumes from the source',
    },
    { command: itemCommands.reveal, label: '$(list-tree) Reveal in Worktrees View' },
  ]
  return actions
    .filter(({ command }) => fits(command))
    .map(({ command, ...entry }) => ({
      ...entry,
      run: execute(command, node),
    }))
}

/** The services whose logs Show Logs... offers, as its description, once `wt info` has answered. */
async function services(context: QuickPickContext, { repository, environment }: EnvironmentNode) {
  const info = await context.store.info(repository, environment.name)
  if (info instanceof Error)
    return undefined
  const labels = new Set(listContainers(info).filter(({ target }) => target !== undefined).map(({ container }) => container.service))
  return labels.size === 0
    ? undefined
    : [...labels].join(', ')
}

/**
 * Opens the quick pick of the status bar item: the actions of the environment
 * this window has open, the other environments to switch to, and Create
 * Environment.... Choosing an environment opens it in this window, as Open
 * Recent does, and its button opens it in a new window.
 */
export async function showQuickPick(context: QuickPickContext): Promise<void> {
  const { tree } = context
  const described = tree.environments().map(node => tree.describe(node))
  const own = described.find(({ current }) => current)
  const others = described.filter(({ current, node }) => !current && node.environment.path !== null)
  const separator = (label: string): Entry => ({ label, kind: vscode.QuickPickItemKind.Separator })
  const entries: Entry[] = []
  const actions = own === undefined
    ? []
    : actionEntries(own)
  if (own !== undefined)
    entries.push(separator(`this window · ${own.state.label}`), ...actions)
  const switching = groupByRepository(others, (description): Entry => ({
    ...environmentItem(description),
    buttons: [newWindowButton],
    run: execute(itemCommands.openInCurrentWindow, description.node),
  }), name => `switch to · ${name}`)
  if (switching.length > 0 && switching[0].kind !== vscode.QuickPickItemKind.Separator)
    entries.push(separator('switch to'))
  entries.push(...switching)
  if (entries.length > 0)
    entries.push(separator(''))
  entries.push({
    label: '$(add) Create Environment...',
    run: execute(itemCommands.createEnvironment),
  })
  const input = vscode.window.createQuickPick<Entry>()
  input.placeholder = 'Action or environment'
  input.matchOnDescription = true
  input.items = entries
  let open = true
  const logs = actions.find(({ label }) => label.endsWith('Show Logs...'))
  if (own !== undefined && logs !== undefined) {
    void services(context, own.node).then((description) => {
      if (description === undefined || !open)
        return
      logs.description = description
      const active = input.activeItems
      input.items = [...entries]
      input.activeItems = active
    })
  }
  await new Promise<void>((resolve) => {
    const subscriptions = [
      input.onDidAccept(() => {
        const [entry] = input.selectedItems
        if (entry?.run === undefined)
          return
        input.hide()
        void entry.run()
      }),
      input.onDidTriggerItemButton(({ item }) => {
        input.hide()
        void vscode.commands.executeCommand(itemCommands.openInNewWindow, item.node)
      }),
      input.onDidHide(() => {
        open = false
        for (const subscription of subscriptions)
          subscription.dispose()
        input.dispose()
        resolve()
      }),
    ]
    input.show()
  })
}

/** Registers the command that opens the quick pick. */
export function registerQuickPickCommand(context: QuickPickContext): vscode.Disposable {
  return vscode.commands.registerCommand(quickPickCommand, async () => showQuickPick(context))
}
