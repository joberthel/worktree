/*
 * A small stand-in for the `vscode` module, so unit tests run outside VS
 * Code. Vitest resolves `vscode` to this file. `fake` lets a test set up the
 * workspace and look at what the extension registered.
 */

import type { FakeWindowStateValue } from './window-state.js'
import { EventEmitter } from './events.js'
import { FakeQuickInput } from './quick-input.js'
import { FakeShellIntegration } from './shell-integration.js'
import { FakeWindowState } from './window-state.js'

export { EventEmitter } from './events.js'
export { FakeQuickInput, QuickInputButtons, QuickPickItemKind } from './quick-input.js'
export type { FakeQuickInputButton, FakeQuickPickItem } from './quick-input.js'
export { TerminalShellExecutionCommandLineConfidence } from './shell-integration.js'

type Listener<T> = (value: T) => unknown

export enum TreeItemCollapsibleState {
  None = 0,
  Collapsed = 1,
  Expanded = 2,
}

export class TreeItem {
  id?: string
  description?: string
  iconPath?: unknown
  tooltip?: unknown
  contextValue?: string
  accessibilityInformation?: { label: string }
  command?: { command: string, title: string, arguments?: unknown[] }

  constructor(public label: string, public collapsibleState = TreeItemCollapsibleState.None) {}
}

export class ThemeColor {
  constructor(readonly id: string) {}
}

export class ThemeIcon {
  constructor(readonly id: string, readonly color?: ThemeColor) {}
}

/** A theme icon such as `$(copy)` or `$(loading~spin)`, and a backslash that escapes it. */
const iconPattern = /(\\)?\$\([a-z0-9-]+(?:~[a-z]+)?\)/gi

export class MarkdownString {
  value = ''
  isTrusted?: boolean | { enabledCommands: string[] }
  supportThemeIcons?: boolean
  supportHtml?: boolean

  /**
   * Escapes text as VS Code 1.148 does: theme icons when they are supported,
   * Markdown syntax, a hyphen that starts a line, and `>`. Spaces and tabs
   * become `&nbsp;`, and a line break starts a new paragraph. VS Code 1.93
   * escaped every hyphen, which renders the same.
   */
  appendText(text: string) {
    const icons = this.supportThemeIcons === true
      ? text.replace(iconPattern, (icon, escaped?: string) => escaped === undefined
          ? `\\${icon}`
          : icon)
      : text
    this.value += icons
      .replace(/[\\`*_{}[\]()#+!~]/g, '\\$&')
      .replace(/^([ \t]*)-/gm, '$1\\-')
      .replace(/[ \t]+/g, spaces => '&nbsp;'.repeat(spaces.length))
      .replace(/>/g, '\\>')
      .replace(/\n/g, '\n\n')
    return this
  }

  appendMarkdown(text: string) {
    this.value += text
    return this
  }
}

/** A parsed URI. Like VS Code, it keeps the case of the scheme and takes `file` when the value has none. */
export class FakeUri {
  constructor(readonly scheme: string, private readonly value: string) {}

  toString() {
    return this.value
  }
}

/** A URI made of its parts, such as the ones of a virtual document. Like VS Code's, it encodes the query in `toString`. */
export class FakeComponentsUri {
  readonly scheme: string
  readonly path: string
  readonly query: string

  constructor({ scheme, path = '', query = '' }: { scheme: string, path?: string, query?: string }) {
    this.scheme = scheme
    this.path = path
    this.query = query
  }

  toString() {
    const query = this.query === ''
      ? ''
      : `?${encodeURIComponent(this.query)}`
    return `${this.scheme}:${encodeURI(this.path)}${query}`
  }
}

export const Uri = {
  file: (path: string) => ({ scheme: 'file', fsPath: path, path }),
  parse: (value: string) => new FakeUri(/^([a-z][\w+.-]*):/i.exec(value)?.[1] ?? 'file', value),
  from: (components: { scheme: string, path?: string, query?: string }) => new FakeComponentsUri(components),
}

export class RelativePattern {
  constructor(readonly base: { fsPath: string }, readonly pattern: string) {}
}

export class FakeWatcher {
  readonly created = new EventEmitter<unknown>()
  readonly changed = new EventEmitter<unknown>()
  readonly deleted = new EventEmitter<unknown>()
  readonly onDidCreate = this.created.event
  readonly onDidChange = this.changed.event
  readonly onDidDelete = this.deleted.event
  disposed = false

  constructor(readonly pattern: RelativePattern) {}

  dispose() {
    this.disposed = true
  }
}

export class FakeLog {
  readonly lines: string[] = []
  disposed = false
  /** How often the output was shown. */
  shown = 0
  readonly trace = (message: string) => this.lines.push(`trace ${message}`)
  readonly debug = (message: string) => this.lines.push(`debug ${message}`)
  readonly info = (message: string) => this.lines.push(`info ${message}`)
  readonly warn = (message: string) => this.lines.push(`warn ${message}`)
  readonly error = (message: string) => this.lines.push(`error ${message}`)

  show() {
    this.shown++
  }

  dispose() {
    this.disposed = true
  }
}

export enum ProgressLocation {
  SourceControl = 1,
  Window = 10,
  Notification = 15,
}

/** A progress notification of `window.withProgress`, which a test can cancel like the user. */
export class FakeProgress {
  /** The messages reported so far. */
  readonly messages: Array<string | undefined> = []
  finished = false
  cancelled = false
  private readonly cancellation = new EventEmitter<undefined>()
  readonly token = {
    isCancellationRequested: false,
    onCancellationRequested: this.cancellation.event,
  }

  constructor(readonly options: { location: ProgressLocation, title?: string, cancellable?: boolean }) {}

  /** Clicks Cancel. Like VS Code, the notification closes, while the task goes on until it ends. */
  cancel() {
    this.cancelled = true
    this.token.isCancellationRequested = true
    this.cancellation.fire(undefined)
  }
}

/** A notification of `showErrorMessage`, `showWarningMessage` or `showInformationMessage`. */
export interface FakeMessage {
  severity: 'error' | 'warning' | 'information'
  message: string
  items: string[]
  /** The options of a message that has them, such as a modal dialog. */
  options?: { modal?: boolean, detail?: string }
}

export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}

export class FakeStatusBarItem {
  name?: string
  text = ''
  tooltip?: unknown
  command?: string | { command: string, title: string, arguments?: unknown[] }
  accessibilityInformation?: { label: string }
  visible = false
  disposed = false

  constructor(readonly id: string, readonly alignment: StatusBarAlignment, readonly priority?: number) {}

  show() {
    this.visible = true
  }

  hide() {
    this.visible = false
  }

  dispose() {
    this.visible = false
    this.disposed = true
  }
}

/** What the extension passes to `window.createTerminal`. */
export interface FakeTerminalOptions {
  name?: string
  shellPath?: string
  shellArgs?: string[]
  cwd?: string | { fsPath: string }
  env?: Record<string, string>
  iconPath?: ThemeIcon
  isTransient?: boolean
}

export class FakeTerminal {
  shown = 0
  /** The `preserveFocus` argument of each `show`. */
  readonly preservedFocus: Array<boolean | undefined> = []
  disposed = false
  /** Like VS Code's, it is undefined while the process of the terminal runs. */
  exitStatus?: { code: number | undefined }

  /** `closed` fires `window.onDidCloseTerminal`. */
  constructor(readonly options: FakeTerminalOptions, private readonly closed: (terminal: FakeTerminal) => void = () => {}) {}

  show(preserveFocus?: boolean) {
    this.shown++
    this.preservedFocus.push(preserveFocus)
  }

  /** Closes the terminal like VS Code: the process ends, and `onDidCloseTerminal` fires a moment later. */
  dispose() {
    if (this.disposed)
      return
    this.disposed = true
    this.exitStatus ??= { code: undefined }
    queueMicrotask(() => this.closed(this))
  }

  /** The process of the terminal exits with `code`, as when the user presses a key after wt ended. */
  exit(code: number) {
    this.exitStatus = { code }
    this.dispose()
  }
}

/** A picker of `window.showQuickPick`, with its items once they have arrived. */
export interface FakeQuickPick {
  items: Array<{ label: string, description?: string }>
  options?: { title?: string, placeHolder?: string }
}

/** An input box of `window.showInputBox`. */
export interface FakeInputBox {
  title?: string
  prompt?: string
  placeHolder?: string
  value?: string
  validateInput?: (value: string) => string | undefined | null | Thenable<string | undefined | null>
}

function createFake() {
  return {
    folders: [] as Array<{ uri: { scheme: string, fsPath: string } }>,
    configuration: new Map<string, unknown>(),
    contexts: new Map<string, unknown>(),
    commands: new Map<string, (...args: unknown[]) => unknown>(),
    watchers: [] as FakeWatcher[],
    logs: [] as FakeLog[],
    treeViews: new Map<string, FakeTreeView>(),
    folderChanges: new EventEmitter<unknown>(),
    configurationChanges: new EventEmitter<{ affectsConfiguration: (section: string) => boolean }>(),
    windowStates: new FakeWindowState(),
    shellIntegration: new FakeShellIntegration(),
    clipboard: '',
    statusBarMessages: [] as Array<{ text: string, timeout: number }>,
    /** The URIs `env.openExternal` was asked to open. */
    opened: [] as string[],
    /** Commands run with `commands.executeCommand`, other than `setContext`. */
    executed: [] as Array<{ command: string, args: unknown[] }>,
    progress: [] as FakeProgress[],
    messages: [] as FakeMessage[],
    /** The button a test clicks in a notification, or undefined to close it. */
    answer: (_message: FakeMessage): string | undefined => undefined,
    statusBarItems: [] as FakeStatusBarItem[],
    terminals: [] as FakeTerminal[],
    terminalClosed: new EventEmitter<FakeTerminal>(),
    quickPicks: [] as FakeQuickPick[],
    /** The item a test picks in a quick pick, or undefined to close it. */
    pick: (_quickPick: FakeQuickPick): unknown => undefined,
    inputBoxes: [] as FakeInputBox[],
    /** The input boxes and quick picks of `createInputBox` and `createQuickPick` that were shown, in order. */
    quickInputs: [] as FakeQuickInput[],
    /** What a test does in an input box or quick pick once it is shown, such as typing and pressing Enter. */
    quickInput: (_input: FakeQuickInput): void => {},
    /** The document of the active editor. */
    activeEditor: undefined as { document: { uri: { scheme: string, fsPath: string } } } | undefined,
    /** What a test types into an input box, or undefined to close it. */
    input: (_box: FakeInputBox): string | undefined => undefined,
    contentProviders: new Map<string, { provideTextDocumentContent: (uri: FakeComponentsUri) => string }>(),
    /** The calls of `workspace.updateWorkspaceFolders`. */
    folderUpdates: [] as Array<{ start: number, deleteCount: number, folders: unknown[] }>,
  }
}

export const fake = createFake()

/** Forgets everything a previous test set up or registered. */
export function resetFake() {
  Object.assign(fake, createFake())
}

/** Records a shown input box or quick pick and lets the test act in it. */
function showQuickInput(input: FakeQuickInput) {
  fake.quickInputs.push(input)
  queueMicrotask(() => fake.quickInput(input))
}

/** The parts of a `TreeDataProvider` that `reveal` uses. */
interface FakeTreeDataProvider {
  getTreeItem: (element: unknown) => { id?: string, label?: unknown } | Promise<{ id?: string, label?: unknown }>
  getChildren: (element?: unknown) => unknown[] | Promise<unknown[]>
  getParent?: (element: unknown) => unknown
}

/** A tree view. Like VS Code's, it is hidden until VS Code reports that it shows it. */
export class FakeTreeView {
  visible = false
  disposed = false
  /** The elements `reveal` showed, with its options. */
  readonly revealed: Array<{ element: unknown, options?: { select?: boolean, focus?: boolean, expand?: boolean | number } }> = []
  /** What VS Code would log instead, such as an element that `reveal` cannot find. */
  readonly errors: string[] = []
  private readonly visibility = new EventEmitter<{ visible: boolean }>()
  readonly onDidChangeVisibility = this.visibility.event

  /** `options` is what the extension passed to `createTreeView`. */
  constructor(readonly id: string, readonly options: { treeDataProvider: unknown, showCollapseAll?: boolean }) {}

  /** Shows or hides the view, as when the user opens or closes it. */
  setVisible(visible: boolean) {
    this.visible = visible
    this.visibility.fire({ visible })
  }

  /**
   * Like VS Code's `ExtHostTreeView`, it follows `getParent` up to the root,
   * then finds each element of that chain among the children of its parent
   * by the ID of its tree item, or by its label without one. When an element
   * cannot be found, VS Code logs an error and reveals nothing.
   */
  async reveal(element: unknown, options?: { select?: boolean, focus?: boolean, expand?: boolean | number }) {
    const provider = this.options.treeDataProvider as FakeTreeDataProvider
    if (typeof provider.getParent !== 'function')
      throw new TypeError('Required registered TreeDataProvider to implement \'getParent\' method to access \'reveal\' method')
    const handleOf = async (node: unknown) => {
      const item = await provider.getTreeItem(node)
      return item.id ?? String(item.label)
    }
    const chain = [element]
    for (let parent = await provider.getParent(element); parent !== undefined && parent !== null; parent = await provider.getParent(parent))
      chain.unshift(parent)
    let parent: unknown
    for (const node of chain) {
      const handle = await handleOf(node)
      const children = await provider.getChildren(parent)
      const handles = await Promise.all(children.map(handleOf))
      const index = handles.indexOf(handle)
      if (index === -1) {
        this.errors.push(`Cannot resolve tree item for element ${handle}`)
        return
      }
      parent = children[index]
    }
    this.revealed.push({ element, options })
  }

  dispose() {
    this.disposed = true
    fake.treeViews.delete(this.id)
  }
}

/** The workspace state of an extension, as `ExtensionContext.workspaceState` keeps it. */
export class FakeMemento {
  readonly values = new Map<string, unknown>()

  get<T>(key: string, defaultValue?: T) {
    return (this.values.has(key)
      ? this.values.get(key)
      : defaultValue) as T | undefined
  }

  async update(key: string, value: unknown) {
    if (value === undefined)
      this.values.delete(key)
    else
      this.values.set(key, value)
  }
}

/** A workspace folder with a `file:` URI, as `workspace.workspaceFolders` lists it. */
export function folder(path: string, scheme = 'file') {
  return {
    uri: { scheme, fsPath: path },
  }
}

export const env = {
  clipboard: {
    writeText: async (text: string) => {
      fake.clipboard = text
    },
  },
  openExternal: async (target: FakeUri) => {
    fake.opened.push(target.toString())
    return true
  },
}

/** Shows a notification, or a dialog with options, and resolves with the button `fake.answer` clicks. */
async function showMessage(severity: FakeMessage['severity'], message: string, items: Array<string | NonNullable<FakeMessage['options']>>) {
  const [first, ...rest] = items
  const shown: FakeMessage = typeof first === 'object'
    ? {
        severity,
        message,
        items: rest as string[],
        options: first,
      }
    : { severity, message, items: items as string[] }
  fake.messages.push(shown)
  return fake.answer(shown)
}

export const window = {
  setStatusBarMessage: (text: string, timeout: number) => {
    fake.statusBarMessages.push({ text, timeout })
    return {
      dispose: () => {},
    }
  },
  showErrorMessage: async (message: string, ...items: string[]) => showMessage('error', message, items),
  showWarningMessage: async (message: string, ...items: Array<string | NonNullable<FakeMessage['options']>>) => showMessage('warning', message, items),
  showInformationMessage: async (message: string, ...items: string[]) => showMessage('information', message, items),
  withProgress: async <T>(
    options: { location: ProgressLocation, title?: string, cancellable?: boolean },
    task: (progress: { report: (value: { message?: string }) => void }, token: FakeProgress['token']) => Promise<T>,
  ) => {
    const progress = new FakeProgress(options)
    fake.progress.push(progress)
    try {
      return await task({
        report: value => progress.messages.push(value.message),
      }, progress.token)
    }
    finally {
      progress.finished = true
    }
  },
  createStatusBarItem: (id: string, alignment: StatusBarAlignment, priority?: number) => {
    const item = new FakeStatusBarItem(id, alignment, priority)
    fake.statusBarItems.push(item)
    return item
  },
  createTerminal: (options: FakeTerminalOptions) => {
    const terminal = new FakeTerminal(options, closed => fake.terminalClosed.fire(closed))
    fake.terminals.push(terminal)
    return terminal
  },
  onDidCloseTerminal: (listener: Listener<FakeTerminal>) => fake.terminalClosed.event(listener),
  /**
   * Like VS Code, it takes the items or a promise of them, and rejects with
   * the error of a promise that fails. A test sees the picker once the items
   * have arrived.
   */
  showQuickPick: async <T extends { label: string }>(items: T[] | Thenable<T[]>, options?: FakeQuickPick['options']) => {
    const quickPick: FakeQuickPick = { items: await items, options }
    fake.quickPicks.push(quickPick)
    return fake.pick(quickPick) as T | undefined
  },
  createInputBox: () => new FakeQuickInput('inputBox', showQuickInput),
  createQuickPick: () => new FakeQuickInput('quickPick', showQuickInput),
  get activeTextEditor() {
    return fake.activeEditor
  },
  showInputBox: async (options: FakeInputBox) => {
    fake.inputBoxes.push(options)
    return fake.input(options)
  },
  createOutputChannel: () => {
    const log = new FakeLog()
    fake.logs.push(log)
    return log
  },
  createTreeView: (id: string, options: { treeDataProvider: unknown, showCollapseAll?: boolean }) => {
    const view = new FakeTreeView(id, options)
    fake.treeViews.set(id, view)
    return view
  },
  get state() {
    return fake.windowStates.state
  },
  onDidChangeWindowState: (listener: Listener<FakeWindowStateValue>) => fake.windowStates.event(listener as Listener<{ focused: boolean, active?: boolean }>),
  onDidStartTerminalShellExecution: (listener: Listener<unknown>) => fake.shellIntegration.started.event(listener),
  onDidEndTerminalShellExecution: (listener: Listener<unknown>) => fake.shellIntegration.ended.event(listener),
}

export const workspace = {
  get workspaceFolders() {
    return fake.folders.length > 0
      ? fake.folders
      : undefined
  },
  getConfiguration: (section: string) => ({
    get: (key: string) => fake.configuration.get(`${section}.${key}`),
  }),
  createFileSystemWatcher: (pattern: RelativePattern) => {
    const watcher = new FakeWatcher(pattern)
    fake.watchers.push(watcher)
    return watcher
  },
  onDidChangeWorkspaceFolders: (listener: Listener<unknown>) => fake.folderChanges.event(listener),
  updateWorkspaceFolders: (start: number, deleteCount: number, ...folders: unknown[]) => {
    fake.folderUpdates.push({ start, deleteCount, folders })
    return true
  },
  registerTextDocumentContentProvider: (scheme: string, provider: { provideTextDocumentContent: (uri: FakeComponentsUri) => string }) => {
    fake.contentProviders.set(scheme, provider)
    return {
      dispose: () => fake.contentProviders.delete(scheme),
    }
  },
  onDidChangeConfiguration: (listener: Listener<{ affectsConfiguration: (section: string) => boolean }>) => fake.configurationChanges.event(listener),
}

export const commands = {
  registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
    fake.commands.set(id, handler)
    return {
      dispose: () => fake.commands.delete(id),
    }
  },
  executeCommand: async (id: string, ...args: unknown[]) => {
    if (id === 'setContext') {
      fake.contexts.set(args[0] as string, args[1])
      return undefined
    }
    fake.executed.push({ command: id, args })
    return fake.commands.get(id)?.(...args)
  },
}
