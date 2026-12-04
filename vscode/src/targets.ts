import type { EnvironmentDescription, EnvironmentNode, EnvironmentTree } from './tree.js'
import * as vscode from 'vscode'
import { itemCommands } from './commands.js'
import { escapeIcons, stateIcon } from './environments.js'

/**
 * The context key that lists the commands of an environment, separated by
 * spaces, that can act on at least one environment of the workspace. The
 * Command Palette offers only those, and asks for the environment.
 */
export const applicableCommandsKey = 'wt.applicableCommands'

const any = /^environment\./
const withPath = /^environment\.\w+\.path\b/
const running = /^environment\.running\b/
const startable = /^environment\.(?:stopped|finished|missing)\b/
const current = /\.current\b/
const operating = /\.operating\b/

/**
 * Whether a command can act on an environment with this context value. These
 * are the conditions of the context menu of a row in package.json.
 */
const applies: Record<string, (contextValue: string) => boolean> = {
  [itemCommands.openUrl]: value => /^environment\.running\b.*\.url\b/.test(value),
  [itemCommands.start]: value => startable.test(value),
  [itemCommands.stop]: value => running.test(value),
  [itemCommands.restart]: value => running.test(value),
  [itemCommands.openInNewWindow]: value => withPath.test(value) && !current.test(value),
  [itemCommands.openInCurrentWindow]: value => withPath.test(value) && !current.test(value),
  [itemCommands.openTerminal]: value => withPath.test(value),
  [itemCommands.openInIntegratedTerminal]: value => withPath.test(value),
  [itemCommands.revealInFinder]: value => withPath.test(value),
  [itemCommands.revealInFileExplorer]: value => withPath.test(value),
  [itemCommands.openContainingFolder]: value => withPath.test(value),
  [itemCommands.copyPath]: value => withPath.test(value),
  [itemCommands.reveal]: value => any.test(value),
  [itemCommands.showLogs]: value => /^environment\.(?:running|stopped|finished|failed)\b/.test(value),
  [itemCommands.openShell]: value => running.test(value),
  [itemCommands.runComposeCommand]: value => /^environment\.(?:running|stopped|finished|missing|failed)\b/.test(value),
  [itemCommands.showDetails]: value => any.test(value),
  [itemCommands.reset]: value => any.test(value) && !operating.test(value),
  [itemCommands.remove]: value => any.test(value) && !operating.test(value),
  [itemCommands.unlock]: value => /^environment\.busy\b/.test(value) && !operating.test(value),
}

/** Whether a command of an environment can act on an environment with this context value. */
export function appliesTo(command: string, contextValue: string) {
  return applies[command]?.(contextValue) ?? false
}

/** The commands of an environment that can act on at least one of the environments with these context values. */
export function applicableCommands(contextValues: readonly string[]) {
  return Object.keys(applies).filter(command => contextValues.some(value => appliesTo(command, value)))
}

/** An environment in a quick pick. */
export interface EnvironmentItem extends vscode.QuickPickItem {
  node: EnvironmentNode
}

/**
 * An environment as a quick pick lists it. Its icon cannot have the color of
 * the state, so the description names the state, followed by the branch when
 * it differs from the name, and "this window" or the host of the URL.
 */
export function environmentItem({ node, presentation, state }: EnvironmentDescription): EnvironmentItem {
  return {
    label: `$(${stateIcon(state.kind).id}) ${escapeIcons(presentation.label)}`,
    description: escapeIcons([state.label, presentation.description].filter(part => part !== '').join(' · ')),
    node,
  }
}

/** A separator with the name of each repository, when the environments come from several. */
export function groupByRepository<T extends vscode.QuickPickItem>(described: readonly EnvironmentDescription[], item: (description: EnvironmentDescription) => T, label = (name: string) => name): Array<T | vscode.QuickPickItem> {
  const repositories = new Set(described.map(({ node }) => node.repository.commonDir))
  const items: Array<T | vscode.QuickPickItem> = []
  let last: string | undefined
  for (const description of described) {
    const { commonDir, name } = description.node.repository
    if (repositories.size > 1 && commonDir !== last) {
      items.push({
        label: label(name),
        kind: vscode.QuickPickItemKind.Separator,
      })
    }
    last = commonDir
    items.push(item(description))
  }
  return items
}

/** The tree's environments and how it describes them. */
export type EnvironmentSource = Pick<EnvironmentTree, 'environments' | 'describe' | 'onDidChangeTreeData'>

/**
 * Asks for the environment a command acts on when it runs without a row,
 * such as from the Command Palette. It offers only the environments that
 * the command can act on, with the one of this window first, so that Enter
 * picks it, and its repository before the others. When only one fits, it
 * takes that one without asking, as the Git extension does with
 * repositories.
 */
export async function chooseEnvironment(source: EnvironmentSource, command: string): Promise<EnvironmentNode | undefined> {
  const fitting = source.environments()
    .map(node => source.describe(node))
    .filter(({ presentation }) => appliesTo(command, presentation.contextValue))
  const home = fitting.find(({ current }) => current)?.node.repository.commonDir
  const rank = ({ node, current }: EnvironmentDescription) => Number(node.repository.commonDir !== home) * 2 + Number(!current)
  const described = fitting.sort((a, b) => rank(a) - rank(b))
  if (described.length === 0) {
    void vscode.window.showInformationMessage('No environment fits this command.')
    return undefined
  }
  if (described.length === 1)
    return described[0].node
  const picked = await vscode.window.showQuickPick(groupByRepository(described, environmentItem), {
    placeHolder: 'Select an environment',
    matchOnDescription: true,
  })
  return (picked as EnvironmentItem | undefined)?.node
}

/** Keeps the context key of the commands that can act on an environment up to date. */
export class ApplicableCommands implements vscode.Disposable {
  private readonly subscription: { dispose: () => unknown }
  private value?: string

  constructor(private readonly source: EnvironmentSource) {
    this.subscription = source.onDidChangeTreeData(() => this.update())
    this.update()
  }

  dispose() {
    this.subscription.dispose()
  }

  private update() {
    const value = applicableCommands(this.source.environments().map(node => this.source.describe(node).presentation.contextValue)).join(' ')
    if (value === this.value)
      return
    this.value = value
    void vscode.commands.executeCommand('setContext', applicableCommandsKey, value)
  }
}
