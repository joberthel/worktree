import type { Exec } from './cli.js'
import type { EnvironmentNode } from './tree.js'
import { join } from 'node:path'
import * as vscode from 'vscode'
import { Claims } from './claims.js'
import { execProgram, Wt } from './cli.js'
import { registerCommands } from './commands.js'
import { Controller } from './controller.js'
import { registerCreateCommand } from './create.js'
import { registerDestructiveCommands } from './destructive.js'
import { ContainerEvents } from './events.js'
import { ExternalOperations } from './external.js'
import { registerFilterCommands, revealer, StateFilter } from './filter.js'
import { InfoDocuments } from './info-documents.js'
import { registerInspectCommands } from './inspect.js'
import { registerLinkedCommands } from './linked.js'
import { Operations } from './operations.js'
import { registerQuickPickCommand } from './quick-pick.js'
import { EnvironmentStatus } from './status.js'
import { EnvironmentStore } from './store.js'
import { ApplicableCommands, chooseEnvironment } from './targets.js'
import { TerminalRuns } from './terminal-runs.js'
import { EnvironmentTerminals } from './terminals.js'
import { EnvironmentTree } from './tree.js'

/** Runs a program and writes the command and any failure to the log. */
function loggedExec(log: vscode.LogOutputChannel): Exec {
  return async (file, args, cwd) => {
    const command = [file, ...args].join(' ')
    log.debug(`${command} (in ${cwd})`)
    return execProgram(file, args, cwd).catch((error: unknown) => {
      log.debug(`${command} failed: ${(error as Error).message}`)
      throw error
    })
  }
}

/** The `wt.path` setting, or `wt` to find it on the PATH. */
function configuredExecutable() {
  const path = vscode.workspace.getConfiguration('wt').get<string>('path')?.trim() ?? ''
  return path === ''
    ? 'wt'
    : path
}

/**
 * Registers Refresh Worktrees, finds the repositories again when the
 * workspace folders or the `wt.path` setting change, and refreshes when the
 * window gets the focus.
 */
function registerRefresh(controller: Controller, store: EnvironmentStore) {
  return [
    vscode.commands.registerCommand('wt.refresh', async () => controller.refresh()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void controller.reload()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('wt.path'))
        void controller.reload()
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused)
        void store.refresh()
    }),
  ]
}

export function activate(context: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel('wt', { log: true })
  const exec = loggedExec(log)
  const wt = new Wt(configuredExecutable, exec)
  const store = new EnvironmentStore(wt)
  const controller = new Controller(wt, store, exec, log)
  const operations = new Operations(configuredExecutable, store, log)
  const filter = new StateFilter(context.workspaceState)
  const tree = new EnvironmentTree(store, () => controller.folders, operations, filter, {
    light: vscode.Uri.file(context.asAbsolutePath('images/loading-light.svg')),
    dark: vscode.Uri.file(context.asAbsolutePath('images/loading-dark.svg')),
  })
  const view = vscode.window.createTreeView('wt.environments', { treeDataProvider: tree, showCollapseAll: true })
  const terminals = new EnvironmentTerminals(configuredExecutable, context.asAbsolutePath('dist/terminal.js'))
  const documents = new InfoDocuments(wt)
  const terminalRuns = new TerminalRuns(configuredExecutable)
  const reveal = revealer(filter, tree, view)
  const show = async (node: EnvironmentNode) => reveal(node, { select: true, focus: true })
  context.subscriptions.push(
    log,
    controller,
    operations,
    tree,
    view,
    terminals,
    documents,
    new ContainerEvents(store, view, log),
    new EnvironmentStatus(tree, store),
    new ApplicableCommands(tree),
    ...registerFilterCommands(filter, view, tree),
    registerQuickPickCommand({ tree, store }),
    terminalRuns,
    new ExternalOperations({
      store,
      operations,
      terminals: terminalRuns,
      claims: new Claims(join(context.globalStorageUri.fsPath, 'claims'), log),
      workspace: controller,
      wt,
      reveal: show,
    }),
    ...registerCommands({
      operations,
      choose: async command => chooseEnvironment(tree, command),
      reveal: show,
    }),
    ...registerInspectCommands({
      choose: async command => chooseEnvironment(tree, command),
      info: async (repository, name) => store.info(repository, name),
      terminals,
      documents,
      reportError: (title, error, errorContext) => operations.reportError(title, error, errorContext),
    }),
    ...registerDestructiveCommands({
      operations,
      wt,
      exec,
      choose: async command => chooseEnvironment(tree, command),
      terminals,
      store,
    }),
    ...registerLinkedCommands({ store, reveal: show }),
    ...registerCreateCommand({
      operations,
      store,
      exec,
      reveal: async node => reveal(node, { select: true, focus: false }),
    }),
    ...registerRefresh(controller, store),
  )
  void controller.reload()
}

export function deactivate() {}
