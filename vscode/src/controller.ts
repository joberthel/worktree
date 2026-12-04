import type { Exec, Wt } from './cli.js'
import type { Repository } from './repositories.js'
import type { EnvironmentStore } from './store.js'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import * as vscode from 'vscode'
import { WtNotFoundError } from './cli.js'
import { findRepositories } from './repositories.js'
import { isAtLeast, minimumWtVersion } from './version.js'

/** Whether `wt` can be used, as the `wt.cli` context key tells the welcome views. */
export type CliState = 'checking' | 'ready' | 'missing' | 'outdated'

/** Wait this long after the last change in `.git/wt` before running `wt ls`, so one command causes one refresh. */
export const refreshDelay = 250

async function setContext(key: string, value: unknown) {
  await vscode.commands.executeCommand('setContext', key, value)
}

function workspaceFolders() {
  return (vscode.workspace.workspaceFolders ?? [])
    .filter(folder => folder.uri.scheme === 'file')
    .map(folder => folder.uri.fsPath)
}

async function withRealPaths(folders: string[]) {
  const resolved = await Promise.all(folders.map(async folder => realpath(folder).catch(() => folder)))
  return [
    ...new Set([
      ...folders,
      ...resolved,
    ]),
  ]
}

/** Checks `wt`, finds the repositories of the workspace, and keeps their environments up to date. */
export class Controller implements vscode.Disposable {
  /** The workspace folders as given and with symbolic links resolved. */
  folders: readonly string[] = []
  private cli: CliState = 'checking'
  private watchers: vscode.Disposable[] = []
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly subscription: { dispose: () => void }
  private generation = 0

  constructor(
    private readonly wt: Pick<Wt, 'version'>,
    private readonly store: EnvironmentStore,
    private readonly git: Exec,
    private readonly log: vscode.LogOutputChannel,
  ) {
    this.subscription = store.onDidChange(() => void setContext('wt.empty', store.empty))
  }

  /** Checks `wt` again and finds the repositories of the current workspace folders. */
  async reload() {
    const generation = ++this.generation
    this.stopWatching()
    const folders = workspaceFolders()
    const cli = await this.checkCli(folders.at(0) ?? homedir())
    if (generation !== this.generation)
      return
    this.cli = cli
    const repositories = cli === 'ready'
      ? await findRepositories(folders, this.git)
      : []
    const resolved = await withRealPaths(folders)
    if (generation !== this.generation)
      return
    this.folders = resolved
    this.store.setRepositories(repositories)
    await setContext('wt.repositories', repositories.length)
    await setContext('wt.cli', cli)
    this.watchers = repositories.map(repository => this.watch(repository))
    await this.store.refresh()
  }

  /** Runs `wt ls` again, or starts over when `wt` could not be used before. */
  async refresh() {
    if (this.cli === 'ready')
      await this.store.refresh()
    else
      await this.reload()
  }

  dispose() {
    this.generation++
    this.stopWatching()
    this.subscription.dispose()
  }

  private async checkCli(cwd: string): Promise<CliState> {
    try {
      const version = await this.wt.version(cwd)
      if (isAtLeast(version, minimumWtVersion))
        return 'ready'
      this.log.warn(`wt ${version} is older than ${minimumWtVersion}, the oldest version this extension supports.`)
      return 'outdated'
    }
    catch (error) {
      this.log.warn((error as Error).message)
      return error instanceof WtNotFoundError
        ? 'missing'
        : 'outdated'
    }
  }

  /** Refreshes a repository when wt changes its state or locks, which it keeps in `wt/` of the shared Git directory. */
  private watch(repository: Repository) {
    const pattern = new vscode.RelativePattern(vscode.Uri.file(repository.commonDir), 'wt/**')
    const watcher = vscode.workspace.createFileSystemWatcher(pattern)
    const changed = () => this.scheduleRefresh(repository.commonDir)
    watcher.onDidCreate(changed)
    watcher.onDidChange(changed)
    watcher.onDidDelete(changed)
    return watcher
  }

  private scheduleRefresh(commonDir: string) {
    clearTimeout(this.timers.get(commonDir))
    this.timers.set(commonDir, setTimeout(() => {
      this.timers.delete(commonDir)
      void this.store.refresh(commonDir)
    }, refreshDelay))
  }

  private stopWatching() {
    for (const watcher of this.watchers)
      watcher.dispose()
    this.watchers = []
    for (const timer of this.timers.values())
      clearTimeout(timer)
    this.timers.clear()
  }
}
