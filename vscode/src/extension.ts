import type { Exec } from './cli.js'
import * as vscode from 'vscode'
import { execProgram, Wt } from './cli.js'
import { Controller } from './controller.js'
import { EnvironmentStore } from './store.js'
import { copyToClipboard, EnvironmentTree } from './tree.js'

/** How long the status bar confirms a copy. */
export const copiedMessageTimeout = 3000

/** Copies a value from a tooltip, such as a path, and confirms it in the status bar. */
async function copy(value: string) {
  await vscode.env.clipboard.writeText(value)
  vscode.window.setStatusBarMessage(`Copied ${value}`, copiedMessageTimeout)
}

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

export function activate(context: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel('wt', { log: true })
  const exec = loggedExec(log)
  const wt = new Wt(configuredExecutable, exec)
  const store = new EnvironmentStore(wt)
  const controller = new Controller(wt, store, exec, log)
  const tree = new EnvironmentTree(store, () => controller.folders)
  context.subscriptions.push(
    log,
    controller,
    tree,
    vscode.window.createTreeView('wt.environments', { treeDataProvider: tree }),
    vscode.commands.registerCommand('wt.refresh', async () => controller.refresh()),
    vscode.commands.registerCommand(copyToClipboard, copy),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void controller.reload()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('wt.path'))
        void controller.reload()
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused)
        void store.refresh()
    }),
  )
  void vscode.commands.executeCommand('setContext', 'wt.cli', 'checking')
  void controller.reload()
}

export function deactivate() {}
