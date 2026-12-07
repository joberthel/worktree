import type * as vscode from 'vscode'
import type { FakeComponentsUri } from '../test/vscode.js'
import type { Environment, EnvironmentInfo } from './cli.js'
import type { EnvironmentNode, EnvironmentTree } from './tree.js'
import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { info } from '../test/tree.js'
import { fake, FakeMemento, folder, resetFake } from '../test/vscode.js'
import { copiedMessageTimeout } from './commands.js'
import { eventDelay, eventsArguments } from './events.js'
import { activate, deactivate } from './extension.js'
import { decodeRequest } from './terminal-request.js'

let directory: string
let repository: string
let calls: string

/**
 * Writes an executable that answers like wt and appends each command line to
 * `calls`. `wt info` reports `details`, and prints the name of the environment
 * in text format. `wt reset --dry-run` prints a plan. `wt start`, `stop`,
 * `restart` and `reset` print a step on stderr, as wt does without a
 * terminal, and complete. `wt create` does too, and `wt ls` lists the
 * environment it created from then on. `wt info --main` reports the
 * repository as the main checkout, with its project running.
 */
async function fakeWt(environments: Environment[], details?: EnvironmentInfo) {
  const path = join(directory, 'wt')
  await writeFile(path, [
    '#!/usr/bin/env node',
    'const args = process.argv.slice(2)',
    `require('node:fs').appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n')`,
    `if (args[0] === '--version') console.log(JSON.stringify({ version: '1.6.0' }))`,
    `else if (args[0] === 'info' && args[1] === '--main') console.log(JSON.stringify({ path: ${JSON.stringify(repository)}, branch: 'main', projectDirectory: ${JSON.stringify(repository)}, projectName: 'shop', configFiles: [], dockerStatus: 'running', error: null, containers: [] }))`,
    `else if (args[0] === 'info' && args[1] === 'feature/gone') {`,
    `  process.stderr.write('✗ Worktree feature/gone is not managed by wt.\\n')`,
    '  process.exitCode = 1',
    '}',
    `else if (args[0] === 'info' && args.at(-1) === 'text') console.log('Worktree  ' + args[1])`,
    `else if (args[0] === 'info') console.log(${JSON.stringify(JSON.stringify(details ?? null))})`,
    `else if (args[0] === 'reset' && args.includes('--dry-run')) console.log(JSON.stringify({ name: args[1], action: 'reset', completed: false, dryRun: true, plan: { title: 'Reset worktree ' + args[1] + '?', details: [], note: 'Fresh copies.' } }))`,
    `else if (['start', 'stop', 'restart', 'reset'].includes(args[0])) {`,
    `  process.stderr.write('Running ' + args[0] + ' in ' + process.cwd() + '\\n')`,
    `  console.log(JSON.stringify({ name: args[1], action: args[0], completed: true }))`,
    '}',
    `else if (args[0] === 'create') {`,
    `  require('node:fs').writeFileSync(${JSON.stringify(join(directory, 'created'))}, args[1])`,
    `  process.stderr.write('Creating Git worktree ' + args[1] + '\\n')`,
    `  console.log(JSON.stringify({ path: '/code/worktrees/' + args[1], projectName: 'wt-1a2b3c-' + args[1] }))`,
    '}',
    `else {`,
    `  const created = require('node:fs').existsSync(${JSON.stringify(join(directory, 'created'))})`,
    `    ? [{ branch: null, path: null, status: 'ready', dockerStatus: 'running', projectName: null, url: null, name: require('node:fs').readFileSync(${JSON.stringify(join(directory, 'created'))}, 'utf8') }]`,
    '    : []',
    `  console.log(JSON.stringify([...${JSON.stringify(environments)}, ...created]))`,
    '}',
  ].join('\n'))
  await chmod(path, 0o755)
  return path
}

/**
 * Writes an executable named docker that prints one container event of
 * `project`, as `docker events` does, and waits to be ended. The tests put it
 * first on the PATH, so they never reach the real Docker.
 */
async function fakeDocker(project: string) {
  const path = join(directory, 'docker')
  const line = JSON.stringify({
    Type: 'container',
    Action: 'start',
    Actor: {
      Attributes: { 'com.docker.compose.project': project },
    },
  })
  await writeFile(path, [
    '#!/usr/bin/env node',
    `require('node:fs').appendFileSync(${JSON.stringify(calls)}, 'docker ' + process.argv.slice(2).join(' ') + '\\n')`,
    `console.log(${JSON.stringify(line)})`,
    'setTimeout(() => {}, 10000)',
  ].join('\n'))
  await chmod(path, 0o755)
  vi.stubEnv('PATH', `${directory}:${process.env.PATH}`)
}

/** The commands the fakes ran. Unless `all` asks for it, without `wt info --main`, which runs at the same time as each `wt ls`. */
async function commandLines(all = false) {
  const lines = (await readFile(calls, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  return lines.filter(line => all || line !== 'info --main --format json')
}

function start() {
  const context = {
    subscriptions: [] as Array<{ dispose: () => unknown }>,
    asAbsolutePath: (path: string) => join('/extension', path),
    workspaceState: new FakeMemento(),
    globalStorageUri: {
      scheme: 'file',
      fsPath: join(directory, 'storage'),
    },
  }
  activate(context as unknown as vscode.ExtensionContext)
  const view = fake.treeViews.get('wt.environments')
  const tree = view?.options.treeDataProvider as EnvironmentTree
  return { context, view, tree }
}

const environment: Environment = {
  name: 'feature/login',
  branch: 'feature/login',
  path: null,
  status: 'ready',
  dockerStatus: 'running',
  projectName: 'wt-1a2b3c-feature--login',
  url: null,
}

beforeEach(async () => {
  resetFake()
  directory = await mkdtemp(join(tmpdir(), 'wt-vscode-'))
  repository = join(directory, 'shop')
  calls = join(directory, 'calls.log')
  await promisify(execFile)('git', ['init', '--quiet', repository])
  fake.folders = [
    folder(repository),
  ]
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(directory, { recursive: true, force: true })
})

describe('activate', () => {
  it('shows the environments of the workspace repository', async () => {
    fake.configuration.set('wt.path', await fakeWt([
      {
        name: 'feature/login',
        branch: 'feature/login',
        path: repository,
        status: 'ready',
        dockerStatus: 'running',
        projectName: 'wt-1a2b3c-feature--login',
        url: null,
      },
    ]))
    const { view, tree } = start()
    expect(fake.contexts.get('wt.cli')).toBe('checking')
    expect(view?.options.showCollapseAll).toBe(true)
    await vi.waitFor(async () => expect(await tree.getChildren()).toHaveLength(2))
    expect(fake.contexts.get('wt.cli')).toBe('ready')
    const [main, node] = await tree.getChildren()
    expect(tree.getTreeItem(main)).toMatchObject({ label: 'main', description: 'main checkout' })
    expect(tree.getTreeItem(node).description).toBe('this window')
    expect(await commandLines()).toEqual(['--version --format json', 'ls --format json'])
    expect(await commandLines(true)).toContain('info --main --format json')
  })

  it('shows the services that wt info reports below an environment', async () => {
    fake.configuration.set('wt.path', await fakeWt([environment], {
      name: 'feature/login',
      branch: 'feature/login',
      path: repository,
      status: 'ready',
      projectName: 'wt-1a2b3c-feature--login',
      error: null,
      containers: [
        {
          name: 'wt-1a2b3c-feature--login-app-1',
          service: 'app',
          state: 'running',
          status: 'Up 2 hours',
          hostname: null,
          urls: [],
          ports: [],
        },
      ],
      volumes: {},
    }))
    const { tree } = start()
    await vi.waitFor(async () => expect(await tree.getChildren()).toHaveLength(2))
    const [, node] = await tree.getChildren()
    const services = await tree.getChildren(node)
    expect(services.map(service => tree.getTreeItem(service).label)).toEqual(['app'])
    expect(await commandLines()).toContain('info feature/login --format json')
  })

  it('refreshes an environment when docker events reports a change of its containers, while the view is visible', async () => {
    fake.configuration.set('wt.path', await fakeWt([environment]))
    await fakeDocker('wt-1a2b3c-feature--login')
    const { context, view } = start()
    view?.setVisible(true)
    await vi.waitFor(async () => expect((await commandLines()).filter(line => line === 'ls --format json')).toHaveLength(2), { timeout: 10 * eventDelay })
    expect((await commandLines()).slice(0, 3)).toEqual([
      '--version --format json',
      'ls --format json',
      `docker ${eventsArguments.join(' ')}`,
    ])
    for (const subscription of context.subscriptions)
      subscription.dispose()
  })

  it('finds wt on the PATH when wt.path is not set', async () => {
    await fakeWt([])
    vi.stubEnv('PATH', `${directory}:${process.env.PATH}`)
    start()
    // wt ls and wt info --main have answered too, so no fake wt writes to the directory while afterEach removes it.
    await vi.waitFor(async () => expect(await commandLines(true)).toHaveLength(3))
    expect(fake.contexts.get('wt.cli')).toBe('ready')
    expect(await commandLines()).toEqual(['--version --format json', 'ls --format json'])
  })

  it('logs why wt could not be started and asks for it in the welcome view', async () => {
    fake.configuration.set('wt.path', join(directory, 'missing-wt'))
    start()
    await vi.waitFor(() => expect(fake.contexts.get('wt.cli')).toBe('missing'))
    expect(fake.logs[0].lines.some(line => line.startsWith(`debug ${join(directory, 'missing-wt')} --version --format json failed:`))).toBe(true)
  })

  it('runs wt ls again on the refresh command and when the window gets the focus', async () => {
    fake.configuration.set('wt.path', await fakeWt([]))
    start()
    await vi.waitFor(async () => expect(await commandLines(true)).toHaveLength(3))
    await fake.commands.get('wt.refresh')?.()
    fake.windowStates.fire({ focused: false })
    fake.windowStates.fire({ focused: true })
    await vi.waitFor(async () => expect(await commandLines(true)).toHaveLength(7))
    expect((await commandLines()).slice(2)).toEqual(['ls --format json', 'ls --format json'])
  })

  it('starts over when the workspace folders or the wt.path setting change', async () => {
    fake.configuration.set('wt.path', await fakeWt([]))
    start()
    await vi.waitFor(async () => expect(await commandLines(true)).toHaveLength(3))
    fake.configurationChanges.fire({
      affectsConfiguration: section => section === 'editor.fontSize',
    })
    fake.configurationChanges.fire({
      affectsConfiguration: section => section === 'wt.path',
    })
    await vi.waitFor(async () => expect(await commandLines(true)).toHaveLength(6))
    fake.folderChanges.fire({})
    await vi.waitFor(async () => expect(await commandLines(true)).toHaveLength(9))
    expect((await commandLines()).filter(line => line.startsWith('--version'))).toHaveLength(3)
  })

  it('copies a value from the tooltip and confirms it in the status bar by its name', async () => {
    fake.configuration.set('wt.path', await fakeWt([]))
    start()
    await fake.commands.get('wt.copyToClipboard')?.('/code/worktrees/feature--login', 'Path')
    expect(fake.clipboard).toBe('/code/worktrees/feature--login')
    expect(fake.statusBarMessages).toEqual([
      { text: 'Copied Path', timeout: copiedMessageTimeout },
    ])
  })

  it('registers every command that package.json declares, the copy button of the tooltips, the commands of buttons and links in notifications, and the one of the link rows', async () => {
    const manifest = JSON.parse(await readFile(join(__dirname, '../package.json'), 'utf8')) as { contributes: { commands: Array<{ command: string }> } }
    fake.configuration.set('wt.path', await fakeWt([]))
    start()
    expect([
      ...fake.commands.keys(),
    ].sort()).toEqual([
      ...manifest.contributes.commands.map(({ command }) => command),
      'wt.copyToClipboard',
      'wt.startSourceProject',
      'wt.showEnvironment',
      'wt.showLinked',
    ].sort())
  })

  it('stops the environment it asks for with wt stop in its repository, logs the progress, and refreshes it', async () => {
    fake.configuration.set('wt.path', await fakeWt([environment]))
    const { tree } = start()
    await vi.waitFor(async () => expect(await tree.getChildren()).toHaveLength(2))
    fake.pick = ({ items }) => items[0]
    await fake.commands.get('wt.stop')?.()
    expect(fake.progress.map(progress => progress.options.title)).toEqual(['Stopping feature/login'])
    expect(fake.progress[0].messages).toEqual([`Running stop in ${await realpath(repository)}`])
    expect(fake.logs[0].lines).toContain(`info Running stop in ${await realpath(repository)}`)
    expect(fake.messages).toEqual([])
    expect((await commandLines()).slice(2)).toEqual(['stop feature/login --format json', 'ls --format json'])
  })

  it('creates an environment from HEAD of the repository, and selects it in the view once it is ready', async () => {
    fake.configuration.set('wt.path', await fakeWt([environment]))
    const { view, tree } = start()
    await vi.waitFor(async () => expect(await tree.getChildren()).toHaveLength(2))
    fake.quickInput = (input) => {
      if (input.kind === 'inputBox') {
        input.type('fix-cart')
        input.accept()
      }
      else {
        void vi.waitFor(() => expect(input.items).toHaveLength(3)).then(() => input.choose('New branch from HEAD'))
      }
    }
    await fake.commands.get('wt.createEnvironment')?.()
    expect(fake.progress.map(progress => progress.options.title)).toEqual(['Creating fix-cart'])
    expect(fake.progress[0].messages).toEqual(['Creating Git worktree fix-cart'])
    expect(view?.revealed.map(({ element, options }) => [(element as EnvironmentNode).environment.name, options])).toEqual([
      [
        'fix-cart',
        { select: true, focus: false },
      ],
    ])
    expect(fake.messages.map(({ message }) => message)).toEqual(['fix-cart is ready.'])
    expect((await commandLines()).filter(line => line.startsWith('create'))).toEqual(['create fix-cart --format json'])
  })

  it('resets the environment it asks for from the Command Palette after asking with the plan of wt', async () => {
    fake.configuration.set('wt.path', await fakeWt([
      { ...environment, path: repository },
    ]))
    start()
    await vi.waitFor(() => expect(fake.statusBarItems[0].visible).toBe(true))
    fake.answer = message => message.options?.modal === true
      ? 'Reset'
      : undefined
    fake.pick = ({ items }) => items[0]
    await fake.commands.get('wt.reset')?.()
    expect(fake.messages).toEqual([
      {
        severity: 'warning',
        message: 'Reset worktree feature/login?',
        items: ['Reset'],
        options: { modal: true, detail: '\nFresh copies.' },
      },
    ])
    expect((await commandLines()).slice(2)).toEqual([
      'reset feature/login --dry-run --format json',
      'reset feature/login --force --format json',
      'ls --format json',
    ])
  })

  it('shows the environment of this window in the status bar, and on a click its quick pick, which reveals it in the view', async () => {
    fake.configuration.set('wt.path', await fakeWt([
      { ...environment, path: repository },
    ], info({ path: repository, containers: [], volumes: {} })))
    const { view, tree } = start()
    await vi.waitFor(() => expect(fake.statusBarItems[0].visible).toBe(true))
    const [item] = fake.statusBarItems
    expect(item.text).toBe('$(circle-filled) feature/login')
    const command = item.command as { command: string }
    fake.quickInput = input => input.choose('$(list-tree) Reveal in Worktrees View')
    await fake.commands.get(command.command)?.()
    await vi.waitFor(() => expect(view?.revealed).toHaveLength(1))
    expect(view?.revealed).toEqual([
      {
        element: tree.current(),
        options: { select: true, focus: true },
      },
    ])
  })

  it('shows the progress of a reset that runs outside this window, claims it in the global storage, and reveals the environment from its link', async () => {
    fake.configuration.set('wt.path', await fakeWt([
      {
        ...environment,
        status: 'resetting',
        startedAt: new Date().toISOString(),
      },
    ]))
    const { view, tree } = start()
    await vi.waitFor(() => expect(fake.progress).toHaveLength(1))
    expect(fake.progress[0].messages[0]).toMatch(/^Resetting feature\/login, started outside this window\. \[Show in Sidebar\]\(command:wt\.showEnvironment\?/)
    expect(await readdir(join(directory, 'storage', 'claims'))).toHaveLength(1)
    const [, node] = await tree.getChildren()
    await fake.commands.get('wt.showEnvironment')?.((node as EnvironmentNode).repository.commonDir, 'feature/login')
    expect(view?.revealed.map(({ element, options }) => [element, options?.focus])).toEqual([
      [node, true],
    ])
  })

  it('follows the logs of a service in a terminal that runs the configured wt through the terminal process of the extension', async () => {
    const path = await fakeWt([environment], {
      name: 'feature/login',
      branch: 'feature/login',
      path: repository,
      status: 'ready',
      projectName: 'wt-1a2b3c-feature--login',
      error: null,
      containers: [
        {
          name: 'wt-1a2b3c-feature--login-app-1',
          service: 'app',
          state: 'running',
          status: 'Up 2 hours',
          hostname: null,
          urls: [],
          ports: [],
        },
      ],
      volumes: {},
    })
    fake.configuration.set('wt.path', path)
    const { context, tree } = start()
    await vi.waitFor(async () => expect(await tree.getChildren()).toHaveLength(2))
    const [, node] = await tree.getChildren()
    const [app] = await tree.getChildren(node)
    await fake.commands.get('wt.showServiceLogs')?.(app)
    expect(fake.terminals.map(({ options }) => options)).toEqual([
      expect.objectContaining({
        name: 'Logs: app (feature/login)',
        shellPath: process.execPath,
        shellArgs: [
          join('/extension', 'dist/terminal.js'),
          expect.any(String),
        ],
        cwd: repository,
      }),
    ])
    expect(decodeRequest(fake.terminals[0].options.shellArgs?.[1])?.command).toEqual([
      path,
      'docker',
      'feature/login',
      '--',
      'logs',
      '--follow',
      '--tail',
      '200',
      'app',
    ])
    for (const subscription of context.subscriptions)
      subscription.dispose()
  })

  it('shows what wt info prints about an environment in a read-only editor', async () => {
    fake.configuration.set('wt.path', await fakeWt([environment]))
    const { tree } = start()
    await vi.waitFor(async () => expect(await tree.getChildren()).toHaveLength(2))
    const [, node] = await tree.getChildren()
    await fake.commands.get('wt.showDetails')?.(node)
    const [{ args }] = fake.executed.filter(({ command }) => command === 'vscode.open')
    expect(args[2]).toBe('wt info feature/login')
    expect(fake.contentProviders.get('wt-info')?.provideTextDocumentContent(args[0] as FakeComponentsUri)).toBe('Worktree  feature/login\n')
    expect(await commandLines()).toContain('info feature/login --format text')
  })

  it('follows the logs of the environment it asks for from the Command Palette, with the services that wt info reports', async () => {
    fake.configuration.set('wt.path', await fakeWt([
      { ...environment, path: repository },
    ], info({ path: repository, containers: [], volumes: {} })))
    const { context } = start()
    await vi.waitFor(() => expect(fake.statusBarItems[0].visible).toBe(true))
    fake.pick = ({ items }) => items[0]
    await fake.commands.get('wt.showLogs')?.()
    expect(fake.messages).toEqual([
      { severity: 'information', message: 'feature/login has no containers.', items: [] },
    ])
    expect(await commandLines()).toContain('info feature/login --format json')
    for (const subscription of context.subscriptions)
      subscription.dispose()
  })

  it('writes why wt info failed to the output, and shows it', async () => {
    fake.configuration.set('wt.path', await fakeWt([
      { ...environment, name: 'feature/gone' },
    ]))
    const { tree } = start()
    await vi.waitFor(async () => expect(await tree.getChildren()).toHaveLength(2))
    const [, node] = await tree.getChildren()
    await fake.commands.get('wt.showDetails')?.(node)
    expect(fake.messages).toEqual([
      {
        severity: 'error',
        message: 'Worktree feature/gone is not managed by wt.',
        items: ['Show Output'],
      },
    ])
    expect(fake.logs[0].lines).toContain('error Show Details of feature/gone failed (error): Worktree feature/gone is not managed by wt.')
  })

  it('gives back everything it registered', async () => {
    fake.configuration.set('wt.path', await fakeWt([]))
    const { context } = start()
    for (const subscription of context.subscriptions)
      subscription.dispose()
    expect(fake.commands.size).toBe(0)
    expect(fake.treeViews.size).toBe(0)
    expect(fake.contentProviders.size).toBe(0)
    expect(fake.statusBarItems[0].disposed).toBe(true)
    expect(fake.logs[0].disposed).toBe(true)
    expect(deactivate()).toBeUndefined()
  })
})
