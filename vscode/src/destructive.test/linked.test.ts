import type { Mock } from 'vitest'
import type { Exec } from '../cli.js'
import type { Plan } from '../destructive.js'
import type { ErrorContext, OperationOutcome, OperationRequest } from '../operations.js'
import type { Repository } from '../repositories.js'
import type { RepositoryState } from '../store.js'
import type { EnvironmentNode } from '../tree.js'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { environment, repository } from '../../test/tree.js'
import { fake, folder, resetFake, Uri } from '../../test/vscode.js'
import { WtError } from '../cli.js'
import { confirmTitles, registerDestructiveCommands } from '../destructive.js'

/*
 * Reset and Remove of a worktree of a linked pair. wt changes the host
 * environment and the worktree of the nested repository that it runs only
 * from the nested repository.
 */

const shop = repository('shop')

let root: string
/** The checkout of the demo plugin that created its worktree. */
let checkout: string
let host: EnvironmentNode
let nested: EnvironmentNode
/** What `wt … --dry-run --format json` prints, or the error it fails with, by its arguments. */
let answers: Record<string, Plan | Error>
let states: RepositoryState[]
let activities: Map<string, string>
let operations: {
  run: Mock<(request: OperationRequest) => Promise<OperationOutcome<unknown>>>
  reportError: Mock<(title: string, error: Error, context?: ErrorContext) => void>
  activity: Mock<(repository: Repository, name: string) => string | undefined>
}
let json: Mock<(args: readonly string[], cwd: string) => Promise<unknown>>
let exec: Mock<Exec>

const removePlan: Plan = {
  title: 'Remove worktree feature/x?',
  details: [
    { label: 'Directory', value: '/code/worktrees/demo--feature--x/custom/plugins/demo' },
    { label: 'Uncommitted changes', value: '2 files' },
    { label: 'Host worktree', value: '/code/worktrees/demo--feature--x' },
    { label: 'Compose project', value: 'wt-1a2b3c-demo--feature--x' },
    { label: 'Volumes', value: 'wt-1a2b3c-demo--feature--x-db' },
  ],
  note: 'Uncommitted changes in both checkouts and all data in the host\'s volumes will be lost. The branch feature/x is kept.',
}

const resetPlan: Plan = {
  title: 'Reset worktree feature/x?',
  details: [
    { label: 'Directory', value: '/code/worktrees/demo--feature--x/custom/plugins/demo' },
    { label: 'Host worktree', value: '/code/worktrees/demo--feature--x' },
  ],
  note: 'These paths and volumes are overwritten with fresh copies.',
}

beforeEach(async () => {
  resetFake()
  root = await mkdtemp(join(tmpdir(), 'wt-destructive-'))
  checkout = join(root, 'shop', 'custom', 'plugins', 'demo')
  await mkdir(checkout, { recursive: true })
  host = {
    kind: 'environment',
    repository: shop,
    environment: environment({
      name: 'demo/feature/x',
      branch: 'demo/feature/x',
      path: '/code/worktrees/demo--feature--x',
      nested: {
        repository: checkout,
        gitCommonDir: join(root, 'demo', '.git'),
        name: 'feature/x',
        path: '/code/worktrees/demo--feature--x/custom/plugins/demo',
      },
    }),
  }
  nested = {
    kind: 'environment',
    repository: {
      ...repository('demo'),
      cwd: '/code/worktrees/demo--feature--x/custom/plugins/demo',
      folders: ['/code/worktrees/demo--feature--x/custom/plugins/demo'],
    },
    environment: environment({
      name: 'feature/x',
      branch: 'feature/x',
      path: '/code/worktrees/demo--feature--x/custom/plugins/demo',
      host: {
        name: 'demo/feature/x',
        path: '/code/worktrees/demo--feature--x',
        repository: '/code/shop',
        gitCommonDir: '/code/shop/.git',
      },
    }),
  }
  answers = {
    'rm feature/x --dry-run': removePlan,
    'reset feature/x --dry-run': resetPlan,
  }
  states = [
    {
      repository: shop,
      environments: [host.environment],
    },
  ]
  activities = new Map()
  operations = {
    run: vi.fn(async () => ({ status: 'completed', result: {} }) as const),
    reportError: vi.fn(),
    activity: vi.fn((_repository: Repository, name: string) => activities.get(name)),
  }
  json = vi.fn(async (args: readonly string[]) => {
    const answer = answers[args.join(' ')]
    if (answer instanceof Error)
      throw answer
    return { dryRun: true, plan: answer }
  })
  exec = vi.fn<Exec>(async () => ({ stdout: 'worktree /code/demo\0HEAD 1a2b3c\0branch refs/heads/main\0\0', stderr: '' }))
  registerDestructiveCommands({
    operations,
    wt: { json: json as never },
    exec,
    choose: async () => undefined,
    terminals: {
      run: vi.fn(),
    },
    store: {
      list: () => states,
    },
  })
  fake.answer = message => message.options?.modal === true
    ? message.items[0]
    : undefined
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function run(command: string, node: EnvironmentNode) {
  await fake.commands.get(command)?.(node)
}

describe('a host environment', () => {
  it('is removed with the worktree of the nested repository after one dialog, by wt rm in the checkout that created it', async () => {
    await run('wt.remove', host)
    expect(json).toHaveBeenCalledWith(['rm', 'feature/x', '--dry-run'], checkout)
    expect(fake.messages).toEqual([
      {
        severity: 'warning',
        message: 'Remove demo/feature/x and the demo worktree feature/x?',
        items: [confirmTitles.removeBoth],
        options: {
          modal: true,
          detail: [
            'Directory: /code/worktrees/demo--feature--x/custom/plugins/demo',
            'Uncommitted changes: 2 files',
            'Host worktree: /code/worktrees/demo--feature--x',
            'Compose project: wt-1a2b3c-demo--feature--x',
            'Volumes: wt-1a2b3c-demo--feature--x-db',
            '',
            'Uncommitted changes in both checkouts and all data in the host\'s volumes will be lost. The branch feature/x is kept.',
          ].join('\n'),
        },
      },
    ])
    expect(operations.run).toHaveBeenCalledWith({
      repository: shop,
      name: 'demo/feature/x',
      args: ['rm', 'feature/x', '--force'],
      title: 'Removing demo/feature/x and the demo worktree feature/x',
      activity: 'removing',
      cwd: checkout,
      node: host,
      retry: expect.any(Function),
    })
  })

  it('names the nested repository as the view does, and leaves the host worktree that this window has open', async () => {
    states = [
      ...states,
      {
        repository: {
          ...repository('demo'),
          name: 'demo-plugin',
          realCommonDir: join(root, 'demo', '.git'),
        },
        environments: [],
      },
    ]
    fake.folders = [
      folder('/code/worktrees/demo--feature--x'),
    ]
    await run('wt.remove', host)
    expect(fake.messages[0].message).toBe('Remove demo/feature/x and the demo-plugin worktree feature/x?')
    expect(fake.messages[0].options?.detail).toMatch(/kept\.\n\nThis window has the worktree open\. \/code\/demo opens in this window afterwards\.$/)
    expect(fake.executed).toEqual([
      {
        command: 'vscode.openFolder',
        args: [
          Uri.file('/code/demo'),
          { forceReuseWindow: true },
        ],
      },
    ])
  })

  it('is reset with the worktree of the nested repository, by wt reset in the checkout that created it', async () => {
    await run('wt.reset', host)
    expect(json).toHaveBeenCalledWith(['reset', 'feature/x', '--dry-run'], checkout)
    expect(fake.messages[0]).toMatchObject({
      message: 'Reset demo/feature/x and the demo worktree feature/x?',
      items: [confirmTitles.reset],
    })
    expect(operations.run).toHaveBeenCalledWith({
      repository: shop,
      name: 'demo/feature/x',
      args: ['reset', 'feature/x', '--force'],
      title: 'Resetting demo/feature/x and the demo worktree feature/x',
      activity: 'resetting',
      cwd: checkout,
      node: host,
      retry: expect.any(Function),
    })
  })

  it('runs wt in the main checkout of the nested repository when the checkout that created the worktree is gone', async () => {
    await rm(checkout, { recursive: true })
    await mkdir(join(root, 'demo', '.git'), { recursive: true })
    await run('wt.remove', host)
    expect(json).toHaveBeenCalledWith(['rm', 'feature/x', '--dry-run'], join(root, 'demo'))
    expect(operations.run.mock.calls[0][0].cwd).toBe(join(root, 'demo'))
  })

  it('says why when no checkout of the nested repository is left', async () => {
    await rm(checkout, { recursive: true })
    await run('wt.reset', host)
    await run('wt.remove', host)
    const message = `wt changes demo/feature/x only from demo, but neither ${checkout} nor the main checkout of demo exists.`
    expect(operations.reportError.mock.calls).toEqual([
      [
        'Reset demo/feature/x',
        new WtError('error', message),
        {
          node: host,
          retry: expect.any(Function),
        },
      ],
      [
        'Remove demo/feature/x',
        new WtError('error', message),
        {
          node: host,
          retry: expect.any(Function),
        },
      ],
    ])
    expect(json).not.toHaveBeenCalled()
    expect(fake.messages).toEqual([])
  })

  it('changes nothing when the user cancels', async () => {
    fake.answer = () => undefined
    await run('wt.remove', host)
    await run('wt.reset', host)
    expect(fake.messages).toHaveLength(2)
    expect(operations.run).not.toHaveBeenCalled()
  })
})

describe('a worktree of a nested repository', () => {
  it('is removed in its own repository, and the window leaves the host worktree that contains it', async () => {
    answers['rm feature/x --dry-run'] = removePlan
    fake.folders = [
      folder('/code/worktrees/demo--feature--x'),
      folder('/code/notes'),
    ]
    await run('wt.remove', nested)
    expect(json).toHaveBeenCalledWith(['rm', 'feature/x', '--dry-run'], '/code/demo')
    expect(fake.messages[0]).toMatchObject({
      message: 'Remove worktree feature/x?',
      items: [confirmTitles.remove],
    })
    expect(fake.messages[0].options?.detail).toMatch(/This window has the worktree open\. Its folders are closed afterwards\.$/)
    expect(operations.run.mock.calls[0][0]).toMatchObject({
      repository: nested.repository,
      name: 'feature/x',
      args: ['rm', 'feature/x', '--force'],
      title: 'Removing feature/x',
      cwd: '/code/demo',
    })
    expect(fake.folderUpdates).toEqual([
      {
        start: 0,
        deleteCount: 2,
        folders: [
          { uri: fake.folders[1].uri, name: undefined },
        ],
      },
    ])
  })

  it('is removed from its own folder when its host environment is missing', async () => {
    nested.environment.host = { ...nested.environment.host!, path: null }
    nested.repository = repository('demo')
    await run('wt.remove', nested)
    expect(json).toHaveBeenCalledWith(['rm', 'feature/x', '--dry-run'], '/code/demo')
    expect(exec).not.toHaveBeenCalled()
  })
})
