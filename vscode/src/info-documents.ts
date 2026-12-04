import type { Wt } from './cli.js'
import type { Repository } from './repositories.js'
import * as vscode from 'vscode'

/** The scheme of the read-only documents that show what `wt info` prints. */
export const infoScheme = 'wt-info'

/**
 * Shows what `wt info` prints about an environment in a read-only editor
 * titled such as "wt info feature/login". The document shows the output of
 * the last run, and running it again updates an open editor. The extension
 * keeps the output in memory only, so an editor that VS Code restores after a
 * reload asks to run Show Details again. The `onFileSystem:wt-info`
 * activation event lets VS Code activate the extension for such an editor.
 */
export class InfoDocuments implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly texts = new Map<string, string>()
  private readonly changed = new vscode.EventEmitter<vscode.Uri>()
  private readonly registration: vscode.Disposable
  readonly onDidChange = this.changed.event

  constructor(private readonly wt: Pick<Wt, 'text'>) {
    this.registration = vscode.workspace.registerTextDocumentContentProvider(infoScheme, this)
  }

  provideTextDocumentContent(uri: vscode.Uri) {
    return this.texts.get(uri.toString())
      ?? `Run Show Details on ${uri.path.slice(1)} in the Worktrees view to see what wt info prints about it.\n`
  }

  /** Runs `wt info` for an environment and opens what it prints. It rejects with the error of wt. */
  async show(repository: Repository, name: string) {
    const text = await this.wt.text(['info', name], repository.cwd)
    const uri = vscode.Uri.from({ scheme: infoScheme, path: `/${name}`, query: repository.commonDir })
    this.texts.set(uri.toString(), text)
    this.changed.fire(uri)
    // VS Code titles the editor with the label only when options come with it. Empty ones keep its defaults.
    await vscode.commands.executeCommand('vscode.open', uri, {}, `wt info ${name}`)
  }

  dispose() {
    this.registration.dispose()
    this.changed.dispose()
  }
}
