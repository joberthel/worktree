import type * as vscode from 'vscode'
import type { Environment, EnvironmentInfo } from './cli.js'
import type { EnvironmentTree } from './tree.js'
import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, folder, resetFake } from '../test/vscode.js'
import { copiedMessageTimeout } from './commands.js'
import { eventDelay, eventsArguments } from './events.js'
import { activate, deactivate } from './extension.js'

let directory: string
let repository: string
let calls: string

/** Writes an executable that answers like wt and appends each command line to `calls`. `wt info` reports `details`. */
async function fakeWt(environments: Environment[], details?: EnvironmentInfo) {
  const path = join(directory, 'wt')
  await writeFile(path, [
    '#!/usr/bin/env node',
    'const args = process.argv.slice(2)',
    `require('node:fs').appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n')`,
    `if (args[0] === '--version') console.log(JSON.stringify({ version: '1.5.0' }))`,
    `else if (args[0] === 'info') console.log(${JSON.stringify(JSON.stringify(details ?? null))})`,
    `else console.log(${JSON.stringify(JSON.stringify(environments))})`,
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

async function commandLines() {
  return (await readFile(calls, 'utf8').catch(() => '')).split('\n').filter(Boolean)
}

function start() {
  const context = { subscriptions: [] as Array<{ dispose: () => unknown }> }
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
    await vi.waitFor(async () => expect(await tree.getChildren()).toHaveLength(1))
    expect(fake.contexts.get('wt.cli')).toBe('ready')
    expect(tree.getTreeItem((await tree.getChildren())[0]).description).toBe('this window')
    expect(await commandLines()).toEqual(['--version --format json', 'ls --format json'])
  })

  it('shows the services that wt info reports below an environment', async () => {
    fake.configuration.set('wt.path', await fakeWt([environment], {
      name: 'feature/login',
      branch: 'feature/login',
      path: repository,
      status: 'ready',
      projectName: 'wt-1a2b3c-feature--login',
      error: null,
      host: null,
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
    await vi.waitFor(async () => expect(await tree.getChildren()).toHaveLength(1))
    const [node] = await tree.getChildren()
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
    await vi.waitFor(() => expect(fake.contexts.get('wt.cli')).toBe('ready'))
    expect(await commandLines()).toContain('--version --format json')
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
    await vi.waitFor(() => expect(fake.contexts.get('wt.empty')).toBe(true))
    await fake.commands.get('wt.refresh')?.()
    fake.windowStates.fire({ focused: false })
    fake.windowStates.fire({ focused: true })
    await vi.waitFor(async () => expect(await commandLines()).toHaveLength(4))
    expect((await commandLines()).slice(2)).toEqual(['ls --format json', 'ls --format json'])
  })

  it('starts over when the workspace folders or the wt.path setting change', async () => {
    fake.configuration.set('wt.path', await fakeWt([]))
    start()
    await vi.waitFor(async () => expect(await commandLines()).toHaveLength(2))
    fake.configurationChanges.fire({
      affectsConfiguration: section => section === 'editor.fontSize',
    })
    fake.configurationChanges.fire({
      affectsConfiguration: section => section === 'wt.path',
    })
    await vi.waitFor(async () => expect(await commandLines()).toHaveLength(4))
    fake.folderChanges.fire({})
    await vi.waitFor(async () => expect(await commandLines()).toHaveLength(6))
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

  it('registers the commands of the rows', async () => {
    fake.configuration.set('wt.path', await fakeWt([]))
    start()
    expect([
      ...fake.commands.keys(),
    ]).toEqual(expect.arrayContaining([
      'wt.openUrl',
      'wt.openInBrowser',
      'wt.copyUrl',
      'wt.copyVolumeName',
    ]))
  })

  it('gives back everything it registered', async () => {
    fake.configuration.set('wt.path', await fakeWt([]))
    const { context } = start()
    for (const subscription of context.subscriptions)
      subscription.dispose()
    expect(fake.commands.size).toBe(0)
    expect(fake.treeViews.size).toBe(0)
    expect(fake.logs[0].disposed).toBe(true)
    expect(deactivate()).toBeUndefined()
  })
})
