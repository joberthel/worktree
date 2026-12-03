import type * as vscode from 'vscode'
import type { Environment, Exec, Wt } from './cli.js'
import { homedir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, FakeLog, folder, resetFake } from '../test/vscode.js'
import { WtError, WtNotFoundError } from './cli.js'
import { Controller, refreshDelay } from './controller.js'
import { EnvironmentStore } from './store.js'

interface Options {
  version?: Wt['version']
  list?: Wt['list']
  commonDirs?: Record<string, string>
  git?: Exec
}

function gitFor(commonDirs: Record<string, string>): Exec {
  return async (_file, _args, cwd) => {
    if (!(cwd in commonDirs))
      throw new Error('fatal: not a git repository')
    return { stdout: commonDirs[cwd], stderr: '' }
  }
}

function setup({ version = async () => '1.5.0', list = async () => [], commonDirs = { '/code/shop': '/code/shop/.git' }, git: exec = gitFor(commonDirs) }: Options = {}) {
  const wt = {
    version: vi.fn(version),
  }
  const listEnvironments = vi.fn(list)
  const store = new EnvironmentStore({
    list: listEnvironments,
    info: async () => Promise.reject(new Error('wt info was not expected')),
  })
  const git = vi.fn(exec)
  const log = new FakeLog()
  const controller = new Controller(wt, store, git, log as unknown as vscode.LogOutputChannel)
  return {
    wt,
    list: listEnvironments,
    store,
    git,
    log,
    controller,
  }
}

const environment: Environment = {
  name: 'feature/login',
  branch: 'feature/login',
  path: '/code/worktrees/feature--login',
  status: 'ready',
  dockerStatus: 'running',
  projectName: 'wt-1a2b3c-feature--login',
  url: null,
}

beforeEach(() => {
  resetFake()
  fake.folders = [
    folder('/code/shop'),
    folder('/code/worktrees/feature--login'),
  ]
})

afterEach(() => {
  vi.useRealTimers()
})

describe('controller', () => {
  it('lists the environments of the workspace repositories once wt is ready', async () => {
    const { controller, list, store } = setup({
      commonDirs: { '/code/shop': '/code/shop/.git', '/code/worktrees/feature--login': '/code/shop/.git' },
      list: async () => [environment],
    })
    await controller.reload()
    expect(fake.contexts.get('wt.cli')).toBe('ready')
    expect(fake.contexts.get('wt.repositories')).toBe(1)
    expect(fake.contexts.get('wt.empty')).toBe(false)
    expect(list).toHaveBeenCalledWith('/code/shop')
    expect(store.list()[0].environments).toEqual([environment])
    expect(controller.folders).toEqual(['/code/shop', '/code/worktrees/feature--login'])
    expect(fake.watchers.map(watcher => [watcher.pattern.base.fsPath, watcher.pattern.pattern])).toEqual([
      ['/code/shop/.git', 'wt/**'],
    ])
  })

  it('tells the welcome view when the workspace has no environments', async () => {
    const { controller } = setup()
    await controller.reload()
    expect(fake.contexts.get('wt.empty')).toBe(true)
  })

  it('reports a wt that cannot be started', async () => {
    const { controller, log } = setup({
      version: async () => Promise.reject(new WtNotFoundError('wt')),
    })
    await controller.reload()
    expect(fake.contexts.get('wt.cli')).toBe('missing')
    expect(fake.contexts.get('wt.repositories')).toBe(0)
    expect(fake.watchers).toEqual([])
    expect(log.lines).toEqual(['warn Could not run wt. Install wt or set the wt.path setting.'])
  })

  it('reports a wt that is too old', async () => {
    const { controller, log } = setup({
      version: async () => '1.3.0',
    })
    await controller.reload()
    expect(fake.contexts.get('wt.cli')).toBe('outdated')
    expect(log.lines).toEqual(['warn wt 1.3.0 is older than 1.4.0, the oldest version this extension supports.'])
  })

  it('treats a wt that cannot report its version as JSON as too old', async () => {
    const { controller } = setup({
      version: async () => Promise.reject(new WtError('error', 'wt --version printed no JSON. Update wt.')),
    })
    await controller.reload()
    expect(fake.contexts.get('wt.cli')).toBe('outdated')
  })

  it.each([
    ['no folder', []],
    [
      'only a remote folder',
      [
        folder('/shop', 'vscode-remote'),
      ],
    ],
  ])('checks wt from the home directory when %s is open', async (_case, folders) => {
    fake.folders = folders
    const { controller, wt, git } = setup()
    await controller.reload()
    expect(wt.version).toHaveBeenCalledWith(homedir())
    expect(git).not.toHaveBeenCalled()
    expect(fake.contexts.get('wt.repositories')).toBe(0)
  })

  it('refreshes a repository shortly after wt changed its state files', async () => {
    vi.useFakeTimers()
    const { controller, list } = setup()
    await controller.reload()
    const [watcher] = fake.watchers
    watcher.created.fire({})
    watcher.changed.fire({})
    await vi.advanceTimersByTimeAsync(refreshDelay - 1)
    watcher.deleted.fire({})
    await vi.advanceTimersByTimeAsync(refreshDelay - 1)
    expect(list).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('stops watching and drops pending refreshes when it reloads or is disposed', async () => {
    vi.useFakeTimers()
    const { controller, list } = setup()
    await controller.reload()
    const [first] = fake.watchers
    first.changed.fire({})
    await controller.reload()
    expect(first.disposed).toBe(true)
    await vi.advanceTimersByTimeAsync(refreshDelay)
    expect(list).toHaveBeenCalledTimes(2)
    controller.dispose()
    expect(fake.watchers[1].disposed).toBe(true)
  })

  it('ignores a reload that a newer one overtook', async () => {
    let answer: (version: string) => void = () => {}
    const versions = [
      new Promise<string>((resolve) => {
        answer = resolve
      }),
      Promise.resolve('1.5.0'),
    ]
    const { controller } = setup({
      version: async () => versions.shift() as Promise<string>,
    })
    const older = controller.reload()
    await controller.reload()
    answer('1.0.0')
    await older
    expect(fake.contexts.get('wt.cli')).toBe('ready')
  })

  it('stops a reload that is still finding repositories when it is disposed', async () => {
    let dispose = () => {}
    const { controller, store } = setup({
      git: async () => {
        dispose()
        return { stdout: '/code/shop/.git', stderr: '' }
      },
    })
    dispose = () => controller.dispose()
    await controller.reload()
    expect(store.list()).toEqual([])
    expect(fake.contexts.has('wt.cli')).toBe(false)
  })

  it('runs wt ls again when wt is ready and starts over when it was not', async () => {
    let installed = false
    const { controller, wt, list } = setup({
      version: async () => installed
        ? '1.5.0'
        : Promise.reject(new WtNotFoundError('wt')),
    })
    await controller.reload()
    installed = true
    await controller.refresh()
    expect(wt.version).toHaveBeenCalledTimes(2)
    expect(fake.contexts.get('wt.cli')).toBe('ready')
    await controller.refresh()
    expect(wt.version).toHaveBeenCalledTimes(2)
    expect(list).toHaveBeenCalledTimes(2)
  })
})
