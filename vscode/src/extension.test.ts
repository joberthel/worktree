import type * as vscode from 'vscode'
import type { Environment } from './cli.js'
import type { EnvironmentTree } from './tree.js'
import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, folder, resetFake } from '../test/vscode.js'
import { activate, copiedMessageTimeout, deactivate } from './extension.js'

let directory: string
let repository: string
let calls: string

/** Writes an executable that answers like wt and appends each command line to `calls`. */
async function fakeWt(environments: Environment[]) {
  const path = join(directory, 'wt')
  await writeFile(path, [
    '#!/usr/bin/env node',
    'const args = process.argv.slice(2)',
    `require('node:fs').appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n')`,
    `if (args[0] === '--version') console.log(JSON.stringify({ version: '1.5.0' }))`,
    `else console.log(${JSON.stringify(JSON.stringify(environments))})`,
  ].join('\n'))
  await chmod(path, 0o755)
  return path
}

async function commandLines() {
  return (await readFile(calls, 'utf8').catch(() => '')).split('\n').filter(Boolean)
}

function start() {
  const context = { subscriptions: [] as Array<{ dispose: () => unknown }> }
  activate(context as unknown as vscode.ExtensionContext)
  const tree = fake.treeViews.get('wt.environments')?.treeDataProvider as EnvironmentTree
  return { context, tree }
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
    const { tree } = start()
    expect(fake.contexts.get('wt.cli')).toBe('checking')
    await vi.waitFor(() => expect(tree.getChildren()).toHaveLength(1))
    expect(fake.contexts.get('wt.cli')).toBe('ready')
    expect(tree.getTreeItem(tree.getChildren()[0]).description).toBe('this window')
    expect(await commandLines()).toEqual(['--version --format json', 'ls --format json'])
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

  it('copies a value from the tooltip and confirms it in the status bar', async () => {
    fake.configuration.set('wt.path', await fakeWt([]))
    start()
    await fake.commands.get('wt.copyToClipboard')?.('/code/worktrees/feature--login')
    expect(fake.clipboard).toBe('/code/worktrees/feature--login')
    expect(fake.statusBarMessages).toEqual([
      { text: 'Copied /code/worktrees/feature--login', timeout: copiedMessageTimeout },
    ])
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
