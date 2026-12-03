/*
 * A small stand-in for the `vscode` module, so unit tests run outside VS
 * Code. Vitest resolves `vscode` to this file. `fake` lets a test set up the
 * workspace and look at what the extension registered.
 */

type Listener<T> = (value: T) => unknown

export class EventEmitter<T> {
  private readonly listeners = new Set<Listener<T>>()

  readonly event = (listener: Listener<T>) => {
    this.listeners.add(listener)
    return {
      dispose: () => this.listeners.delete(listener),
    }
  }

  fire(value: T) {
    for (const listener of [...this.listeners])
      listener(value)
  }

  dispose() {
    this.listeners.clear()
  }
}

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

export const Uri = {
  file: (path: string) => ({ scheme: 'file', fsPath: path, path }),
  parse: (value: string) => new FakeUri(/^([a-z][\w+.-]*):/i.exec(value)?.[1] ?? 'file', value),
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
  readonly trace = (message: string) => this.lines.push(`trace ${message}`)
  readonly debug = (message: string) => this.lines.push(`debug ${message}`)
  readonly info = (message: string) => this.lines.push(`info ${message}`)
  readonly warn = (message: string) => this.lines.push(`warn ${message}`)
  readonly error = (message: string) => this.lines.push(`error ${message}`)

  dispose() {
    this.disposed = true
  }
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
    windowStates: new EventEmitter<{ focused: boolean }>(),
    clipboard: '',
    statusBarMessages: [] as Array<{ text: string, timeout: number }>,
    /** The URIs `env.openExternal` was asked to open. */
    opened: [] as string[],
  }
}

export const fake = createFake()

/** Forgets everything a previous test set up or registered. */
export function resetFake() {
  Object.assign(fake, createFake())
}

/** A tree view. Like VS Code's, it is hidden until VS Code reports that it shows it. */
export class FakeTreeView {
  visible = false
  disposed = false
  private readonly visibility = new EventEmitter<{ visible: boolean }>()
  readonly onDidChangeVisibility = this.visibility.event

  /** `options` is what the extension passed to `createTreeView`. */
  constructor(readonly id: string, readonly options: { treeDataProvider: unknown, showCollapseAll?: boolean }) {}

  /** Shows or hides the view, as when the user opens or closes it. */
  setVisible(visible: boolean) {
    this.visible = visible
    this.visibility.fire({ visible })
  }

  dispose() {
    this.disposed = true
    fake.treeViews.delete(this.id)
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

export const window = {
  setStatusBarMessage: (text: string, timeout: number) => {
    fake.statusBarMessages.push({ text, timeout })
    return {
      dispose: () => {},
    }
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
  onDidChangeWindowState: (listener: Listener<{ focused: boolean }>) => fake.windowStates.event(listener),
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
    return fake.commands.get(id)?.(...args)
  },
}
