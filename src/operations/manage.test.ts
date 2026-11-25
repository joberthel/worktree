import { Buffer } from 'node:buffer'
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { composeOperation, inspectEnvironment, listEnvironments, removeEnvironment, resetEnvironment, resolveEnvironmentName } from './manage.js'

const mocks = vi.hoisted(() => ({
  docker: vi.fn(),
  run: vi.fn(),
  git: vi.fn(),
  repositoryInfo: vi.fn(),
  loadConfig: vi.fn(),
  cloneNamedVolumes: vi.fn(),
  writeVolumeOverride: vi.fn(),
  composeArgs: vi.fn((_files, _override, _project, _path, args) => ['compose', ...args]),
  composeFilesForWorktree: vi.fn(async (files: string[]) => files),
  worktreeResourceName: vi.fn((name: string) => name.replaceAll('/', '--')),
  copyConfiguredPaths: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  lock: vi.fn(),
}))
vi.mock('../config/load.js', () => ({ loadConfig: mocks.loadConfig }))
vi.mock('../docker/compose.js', () => ({
  cloneNamedVolumes: mocks.cloneNamedVolumes,
  composeArgs: mocks.composeArgs,
  composeFilesForWorktree: mocks.composeFilesForWorktree,
  worktreeResourceName: mocks.worktreeResourceName,
  docker: mocks.docker,
  writeVolumeOverride: mocks.writeVolumeOverride,
}))
vi.mock('../git/repository.js', () => ({ git: mocks.git, repositoryInfo: mocks.repositoryInfo }))
vi.mock('../state/store.js', () => ({ StateStore: class {
  directory: string
  get = mocks.get
  list = mocks.list
  save = mocks.save
  remove = mocks.remove
  lock = mocks.lock
  constructor(gitCommonDir: string) { this.directory = join(gitCommonDir, 'wt') }
} }))
vi.mock('./copy-paths.js', () => ({ copyConfiguredPaths: mocks.copyConfiguredPaths }))
vi.mock('./process.js', () => ({ run: mocks.run }))

const state = {
  schemaVersion: 1 as const,
  repositoryId: 'repo-id',
  name: 'feature',
  path: '/tmp/wt-feature',
  branch: 'feature',
  sourceWorktreePath: '/tmp/source',
  sourceProject: 'source-project',
  composeFiles: ['/tmp/source/compose.yml'],
  overridePath: '/tmp/meta/feature.yml',
  projectName: 'wt-repo-feature',
  volumes: { db: 'wt-repo-feature-db' },
  status: 'ready' as const,
}
let testRoot: string

function enableStdinTTY() {
  const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true })
  return () => {
    if (descriptor)
      Object.defineProperty(process.stdin, 'isTTY', descriptor)
    else
      Reflect.deleteProperty(process.stdin, 'isTTY')
  }
}

describe('environment management', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    testRoot = await mkdtemp(join(tmpdir(), 'wt-manage-'))
    await mkdir(join(testRoot, '.git', 'wt'), { recursive: true })
    await mkdir(join(testRoot, 'managed'), { recursive: true })
    await writeFile(join(testRoot, 'override.yml'), 'volumes: {}\n')
    state.path = join(testRoot, 'managed')
    state.name = 'feature'
    state.branch = 'feature'
    state.projectName = 'wt-repo-feature'
    state.sourceWorktreePath = testRoot
    state.overridePath = join(testRoot, 'override.yml')
    state.volumes = { db: 'wt-repo-feature-db' }
    mocks.repositoryInfo.mockResolvedValue({
      root: testRoot,
      gitCommonDir: join(testRoot, '.git'),
      repositoryRoot: testRoot,
    })
    mocks.git.mockImplementation(async () => `worktree ${await realpath(state.path).catch(() => state.path)}\n`)
    mocks.get.mockResolvedValue(state)
    mocks.list.mockResolvedValue([state])
    mocks.save.mockResolvedValue(undefined)
    mocks.lock.mockResolvedValue(vi.fn())
    mocks.run.mockResolvedValue('')
    mocks.docker.mockResolvedValue('')
    mocks.loadConfig.mockResolvedValue({ copy: [], hooks: {} })
    mocks.cloneNamedVolumes.mockImplementation(async (_project, _repositoryId, _name, _source, _files, options) => {
      await options?.onVolume?.(state.volumes)
      return state.volumes
    })
  })

  afterEach(async () => rm(testRoot, { recursive: true, force: true }))

  it('lists live container states and labels Docker failures as missing', async () => {
    mocks.list.mockResolvedValue([
      state,
      { ...state, name: 'missing' },
    ])
    mocks.docker.mockResolvedValueOnce('running\nrunning').mockRejectedValueOnce(new Error('offline'))
    const result = await listEnvironments('/tmp/source')
    expect(result.map(item => item.dockerStatus)).toEqual(['running', 'missing'])
  })

  it('reports stopped services and lists inspected containers', async () => {
    mocks.docker.mockResolvedValueOnce('exited')
    expect((await listEnvironments('/tmp/source'))[0]?.dockerStatus).toBe('stopped')
    mocks.docker.mockResolvedValueOnce('api\tUp 2 minutes\ndb\tExited')
    await expect(inspectEnvironment('feature', '/tmp/source')).resolves.toMatchObject({
      containers: ['api\tUp 2 minutes', 'db\tExited'],
    })
  })

  it('returns an empty container list when Docker inspection fails', async () => {
    mocks.docker.mockRejectedValueOnce(new Error('daemon unavailable'))
    await expect(inspectEnvironment('feature', '/tmp/source')).resolves.toMatchObject({ containers: [] })
  })

  it.each([
    [
      'start',
      ['up', '-d'],
    ],
    [
      'stop',
      ['stop'],
    ],
    [
      'restart',
      ['restart'],
    ],
    [
      'docker',
      ['logs', '-f'],
    ],
  ] as const)('passes %s operations to compose', async (action, args) => {
    await composeOperation('feature', action, [...args], '/tmp/source')
    expect(mocks.run).toHaveBeenCalledWith('docker', ['compose', ...args], state.path, expect.objectContaining({ COMPOSE_PROJECT_NAME: state.projectName }), action === 'docker')
  })

  it('starts a slash-named worktree using its saved flat directory and project', async () => {
    state.name = 'feat/foo'
    state.branch = 'feat/foo'
    state.path = join(testRoot, 'feat--foo')
    state.projectName = 'wt-repo-feat--foo'
    await expect(composeOperation('feat/foo', 'start', [], testRoot)).resolves.toBe('')
    expect(mocks.composeArgs).toHaveBeenCalledWith(state.composeFiles, state.overridePath, state.projectName, state.path, ['up', '-d'])
    expect(mocks.run).toHaveBeenCalledWith('docker', ['compose', 'up', '-d'], state.path, expect.objectContaining({ COMPOSE_PROJECT_NAME: state.projectName }), false)
  })

  it('detects the managed worktree containing the current directory', async () => {
    const worktree = join(testRoot, 'feat--foo')
    await mkdir(worktree)
    mocks.repositoryInfo.mockResolvedValueOnce({
      root: worktree,
      gitCommonDir: join(testRoot, '.git'),
      repositoryRoot: testRoot,
    })
    mocks.list.mockResolvedValueOnce([
      {
        ...state,
        name: 'missing',
        path: join(testRoot, 'missing'),
      },
      { ...state, name: 'feat/foo', path: worktree },
    ])
    await expect(resolveEnvironmentName(undefined, join(worktree, 'src'))).resolves.toBe('feat/foo')
  })

  it('returns an explicit name without inspecting the repository', async () => {
    await expect(resolveEnvironmentName('feature', testRoot)).resolves.toBe('feature')
    expect(mocks.repositoryInfo).not.toHaveBeenCalled()
  })

  it('rejects detection outside a managed worktree', async () => {
    mocks.repositoryInfo.mockResolvedValueOnce({
      root: testRoot,
      gitCommonDir: join(testRoot, '.git'),
      repositoryRoot: testRoot,
    })
    mocks.list.mockResolvedValueOnce([
      {
        ...state,
        path: join(testRoot, 'feature'),
      },
    ])
    await expect(resolveEnvironmentName(undefined, testRoot)).rejects.toThrow('not inside a managed worktree')
  })

  it('refuses removal from inside the target worktree', async () => {
    await expect(removeEnvironment('feature', state.path, true)).rejects.toThrow('Current directory is inside')
    expect(mocks.lock).not.toHaveBeenCalled()
  })

  it('removes only ownership-verified volumes and the target worktree', async () => {
    await writeFile(join(testRoot, '.git', 'wt', 'feature.json'), '{}')
    mocks.docker.mockResolvedValueOnce(JSON.stringify({ 'com.wt.repository': state.repositoryId, 'com.wt.worktree': state.name }))
    await expect(removeEnvironment('feature', testRoot, true)).resolves.toBe(true)
    expect(mocks.docker).toHaveBeenCalledWith(['volume', 'rm', 'wt-repo-feature-db'], testRoot)
    expect(mocks.run).toHaveBeenCalledWith('git', [
      'worktree',
      'remove',
      '--force',
      state.path,
    ], testRoot)
    expect(mocks.lock).toHaveBeenCalledWith('feature')
    expect(mocks.remove).toHaveBeenCalledWith('feature')
  })

  it('removes metadata for slash-separated worktree names through the state store', async () => {
    state.name = 'feat/foo'
    state.branch = 'feat/foo'
    state.volumes = {}
    await expect(removeEnvironment('feat/foo', testRoot, true)).resolves.toBe(true)
    expect(mocks.remove).toHaveBeenCalledWith('feat/foo')
  })

  it('finishes removing metadata when the worktree was removed by a prior partial attempt', async () => {
    state.name = 'feat/foo'
    state.branch = 'feat/foo'
    state.volumes = {}
    await rm(state.path, { recursive: true, force: true })
    await rm(state.overridePath, { force: true })
    mocks.git.mockResolvedValueOnce('')
    await expect(removeEnvironment('feat/foo', testRoot, true)).resolves.toBe(true)
    expect(mocks.run).not.toHaveBeenCalledWith('git', expect.arrayContaining(['worktree', 'remove']), testRoot)
    expect(mocks.remove).toHaveBeenCalledWith('feat/foo')
  })

  it('removes a partially created worktree without an override file or source volume', async () => {
    state.overridePath = join(testRoot, 'missing-override.yml')
    state.volumes = {}
    await writeFile(join(testRoot, '.git', 'wt', 'feature.json'), '{}')
    await expect(removeEnvironment('feature', testRoot, true)).resolves.toBe(true)
    expect(mocks.run).toHaveBeenCalledWith('git', [
      'worktree',
      'remove',
      '--force',
      state.path,
    ], testRoot)
    expect(mocks.run).not.toHaveBeenCalledWith('docker', expect.arrayContaining(['down']), expect.anything(), expect.anything())
  })

  it('uses the resolved fallback path when removing a worktree whose directory is missing', async () => {
    state.path = join(testRoot, 'missing-managed')
    state.volumes = {}
    await writeFile(join(testRoot, '.git', 'wt', 'feature.json'), '{}')
    await expect(removeEnvironment('feature', testRoot, true)).resolves.toBe(true)
    expect(mocks.run).toHaveBeenCalledWith('git', [
      'worktree',
      'remove',
      '--force',
      state.path,
    ], testRoot)
  })

  it('refuses to remove a volume with mismatched ownership labels', async () => {
    mocks.docker.mockResolvedValueOnce(JSON.stringify({ 'com.wt.repository': 'another-repo', 'com.wt.worktree': state.name }))
    await expect(removeEnvironment('feature', testRoot, true)).rejects.toThrow('ownership labels do not match')
    expect(mocks.docker).not.toHaveBeenCalledWith([
      'volume',
      'rm',
      expect.anything(),
    ], expect.anything())
  })

  it('refuses to remove a volume when Docker returns no labels', async () => {
    mocks.docker.mockResolvedValueOnce('')
    await expect(removeEnvironment('feature', testRoot, true)).rejects.toThrow('ownership labels do not match')
  })

  it('propagates volume inspection errors other than an already removed volume', async () => {
    mocks.docker.mockRejectedValueOnce(new Error('permission denied'))
    await expect(removeEnvironment('feature', testRoot, true)).rejects.toThrow('permission denied')
  })

  it('propagates compose down failures before removing any worktree resources', async () => {
    mocks.run.mockRejectedValueOnce(new Error('compose down failed'))
    await expect(removeEnvironment('feature', testRoot, true)).rejects.toThrow('compose down failed')
    expect(mocks.docker).not.toHaveBeenCalled()
  })

  it('skips volumes already removed after a partial failure', async () => {
    await writeFile(join(testRoot, '.git', 'wt', 'feature.json'), '{}')
    mocks.docker.mockRejectedValueOnce(new Error('No such volume: wt-repo-feature-db'))
    await expect(removeEnvironment('feature', testRoot, true)).resolves.toBe(true)
    expect(mocks.docker).toHaveBeenCalledTimes(1)
    expect(mocks.run).toHaveBeenCalledWith('git', [
      'worktree',
      'remove',
      '--force',
      state.path,
    ], testRoot)
  })

  it('requires force when stdin is not interactive for reset and remove', async () => {
    await expect(removeEnvironment('feature', testRoot)).rejects.toThrow('wt rm requires an interactive terminal or --force')
    await expect(resetEnvironment('feature', testRoot)).rejects.toThrow('wt reset requires an interactive terminal or --force')
    expect(mocks.lock).not.toHaveBeenCalled()
  })

  it('cancels destructive operations when an interactive confirmation is declined', async () => {
    const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true })
    try {
      const remove = removeEnvironment('feature', testRoot)
      setTimeout(() => process.stdin.emit('data', Buffer.from('n\n')), 5)
      await expect(remove).resolves.toBe(false)

      const reset = resetEnvironment('feature', testRoot)
      setTimeout(() => process.stdin.emit('data', Buffer.from('n\n')), 5)
      await expect(reset).resolves.toBe(false)
      expect(mocks.lock).not.toHaveBeenCalled()
    }
    finally {
      if (ttyDescriptor)
        Object.defineProperty(process.stdin, 'isTTY', ttyDescriptor)
      else
        Reflect.deleteProperty(process.stdin, 'isTTY')
    }
  })

  it('continues reset and remove after interactive confirmation', async () => {
    const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true })
    state.volumes = {}
    await writeFile(join(testRoot, '.git', 'wt', 'feature.json'), '{}')
    await writeFile(join(testRoot, 'seed'), 'source')
    mocks.loadConfig.mockResolvedValue({
      copy: ['seed'],
      hooks: {},
    })
    try {
      const remove = removeEnvironment('feature', testRoot)
      setTimeout(() => process.stdin.emit('data', Buffer.from('yes\n')), 5)
      await expect(remove).resolves.toBe(true)

      const reset = resetEnvironment('feature', testRoot)
      setTimeout(() => process.stdin.emit('data', Buffer.from('y\n')), 5)
      await expect(reset).resolves.toBe(true)
      expect(mocks.copyConfiguredPaths).toHaveBeenCalledWith(await realpath(testRoot), state.path, ['seed'], true)
    }
    finally {
      if (ttyDescriptor)
        Object.defineProperty(process.stdin, 'isTTY', ttyDescriptor)
      else
        Reflect.deleteProperty(process.stdin, 'isTTY')
    }
  })

  it('accepts injected Ink confirmation and terminal handoff for remove', async () => {
    const restoreTTY = enableStdinTTY()
    state.volumes = {}
    await writeFile(join(testRoot, '.git', 'wt', 'feature.json'), '{}')
    const confirm = vi.fn().mockResolvedValue(true)
    const handoff = vi.fn().mockResolvedValue(undefined)
    try {
      await expect(removeEnvironment('feature', testRoot, false, confirm, handoff)).resolves.toBe(true)
      expect(confirm).toHaveBeenCalledWith({
        title: 'Remove worktree feature?',
        details: [
          { label: 'Directory', value: await realpath(state.path) },
          { label: 'Compose project', value: state.projectName },
          { label: 'Volumes', value: 'none' },
        ],
        note: 'Uncommitted changes in the worktree and all data in its volumes will be lost. The branch feature is kept.',
        action: 'Remove',
      })
      expect(handoff).toHaveBeenCalledOnce()
    }
    finally {
      restoreTTY()
    }
  })

  it('validates before injected confirmation and hands off before reset work', async () => {
    const restoreTTY = enableStdinTTY()
    state.volumes = {}
    const confirm = vi.fn().mockResolvedValue(true)
    const handoff = vi.fn().mockResolvedValue(undefined)
    try {
      await expect(resetEnvironment('feature', testRoot, false, confirm, handoff)).resolves.toBe(true)
      expect(confirm).toHaveBeenCalledWith({
        title: 'Reset worktree feature?',
        details: [
          { label: 'Directory', value: state.path },
          { label: 'Replaced paths', value: 'none' },
          { label: 'Recreated volumes', value: 'none' },
        ],
        note: `These paths and volumes are overwritten with fresh copies from ${await realpath(testRoot)}. Other files in the worktree are left alone.`,
        action: 'Reset',
      })
      expect(handoff).toHaveBeenCalledOnce()
      expect(mocks.run).toHaveBeenCalledWith('docker', ['compose', 'down'], state.path, process.env)
    }
    finally {
      restoreTTY()
    }
  })

  it('resets copied paths and owned volumes, then starts the environment', async () => {
    mocks.docker.mockResolvedValueOnce(JSON.stringify({ 'com.wt.repository': state.repositoryId, 'com.wt.worktree': state.name }))
    await expect(resetEnvironment('feature', testRoot, true)).resolves.toBe(true)
    const canonicalSource = await realpath(testRoot)
    expect(mocks.copyConfiguredPaths).toHaveBeenCalledWith(canonicalSource, state.path, [], true)
    expect(mocks.run).toHaveBeenCalledWith('docker', ['compose', 'down'], state.path, process.env)
    expect(mocks.cloneNamedVolumes).toHaveBeenCalledWith(state.sourceProject, state.repositoryId, state.name, canonicalSource, state.composeFiles, {
      onVolume: expect.any(Function),
    })
    expect(mocks.run).toHaveBeenCalledWith('docker', ['compose', 'up', '-d'], state.path, expect.objectContaining({ COMPOSE_PROJECT_NAME: state.projectName }), true, undefined)
    expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ready', volumes: state.volumes }))
  })

  it('runs configured reset hooks around compose startup with the required environment', async () => {
    await mkdir(join(testRoot, 'scripts'), { recursive: true })
    await mkdir(join(state.path, 'scripts'), { recursive: true })
    const before = join(state.path, 'scripts', 'before.sh')
    const after = join(state.path, 'scripts', 'after.sh')
    const sourceBefore = join(testRoot, 'scripts', 'before.sh')
    const sourceAfter = join(testRoot, 'scripts', 'after.sh')
    await writeFile(sourceBefore, '#!/bin/sh\n')
    await chmod(sourceBefore, 0o755)
    await writeFile(sourceAfter, '#!/bin/sh\n')
    await chmod(sourceAfter, 0o755)
    await writeFile(before, '#!/bin/sh\n')
    await writeFile(after, '#!/bin/sh\n')
    await chmod(before, 0o755)
    await chmod(after, 0o755)
    mocks.loadConfig.mockResolvedValue({
      copy: ['scripts'],
      hooks: {
        worktree: { before_create: 'scripts/before.sh', after_create: 'scripts/after.sh' },
      },
    })
    mocks.docker.mockResolvedValueOnce(JSON.stringify({ 'com.wt.repository': state.repositoryId, 'com.wt.worktree': state.name }))
    const progressEvents: Array<{ label: string, status: 'started' | 'completed' | 'failed' }> = []
    await expect(resetEnvironment('feature', testRoot, true, undefined, undefined, event => progressEvents.push(event))).resolves.toBe(true)
    const calls = mocks.run.mock.calls
    const beforeIndex = calls.findIndex(call => call[0] === before)
    const startupIndex = calls.findIndex(call => call[0] === 'docker' && Array.isArray(call[1]) && call[1].includes('up'))
    const afterIndex = calls.findIndex(call => call[0] === after)
    expect(beforeIndex).toBeLessThan(startupIndex)
    expect(startupIndex).toBeLessThan(afterIndex)
    expect(calls[startupIndex]).toMatchObject([
      'docker',
      expect.any(Array),
      state.path,
      expect.any(Object),
      false,
      expect.any(Function),
    ])
    expect(progressEvents).toContainEqual({ label: 'Running worktree.before_create hook (scripts/before.sh)', status: 'started' })
    expect(progressEvents).toContainEqual({ label: 'Running worktree.after_create hook (scripts/after.sh)', status: 'started' })
    expect(mocks.copyConfiguredPaths).toHaveBeenCalledWith(await realpath(testRoot), state.path, ['scripts'], true)
    expect(mocks.run).toHaveBeenCalledWith(before, [], state.path, expect.objectContaining({
      WORKTREE_NAME: state.name,
      WORKTREE_PATH: state.path,
      COMPOSE_PROJECT_NAME: state.projectName,
      SOURCE_WORKTREE_PATH: await realpath(testRoot),
    }), false, expect.any(Function))
  })

  it('uses an existing target hook when it is outside configured copy paths', async () => {
    const hook = join(state.path, 'loose.sh')
    await writeFile(hook, '#!/bin/sh\n')
    await chmod(hook, 0o755)
    await mkdir(join(testRoot, 'vendor'))
    mocks.docker.mockResolvedValueOnce(JSON.stringify({ 'com.wt.repository': state.repositoryId, 'com.wt.worktree': state.name }))
    mocks.loadConfig.mockResolvedValue({
      copy: ['vendor'],
      hooks: {
        worktree: { before_create: 'loose.sh' },
      },
    })
    await expect(resetEnvironment('feature', testRoot, true)).resolves.toBe(true)
    expect(mocks.run).toHaveBeenCalledWith(hook, [], state.path, expect.objectContaining({ WORKTREE_NAME: state.name }), true)
  })

  it('runs inline reset hooks through sh around Compose startup', async () => {
    const before = 'echo before'
    const after = 'echo after'
    mocks.docker.mockResolvedValueOnce(JSON.stringify({ 'com.wt.repository': state.repositoryId, 'com.wt.worktree': state.name }))
    mocks.loadConfig.mockResolvedValue({
      copy: [],
      hooks: {
        worktree: {
          before_create: { script: before },
          after_create: { script: after },
        },
      },
    })
    await expect(resetEnvironment('feature', testRoot, true)).resolves.toBe(true)
    const calls = mocks.run.mock.calls
    const beforeIndex = calls.findIndex(call => call[0] === '/bin/sh' && Array.isArray(call[1]) && call[1].includes(before))
    const startupIndex = calls.findIndex(call => call[0] === 'docker' && Array.isArray(call[1]) && call[1].includes('up'))
    const afterIndex = calls.findIndex(call => call[0] === '/bin/sh' && Array.isArray(call[1]) && call[1].includes(after))
    expect(beforeIndex).toBeGreaterThan(-1)
    expect(beforeIndex).toBeLessThan(startupIndex)
    expect(startupIndex).toBeLessThan(afterIndex)
  })

  it('runs source reset hooks in the originating checkout around the worktree hooks', async () => {
    const sourceRoot = await realpath(testRoot)
    const sourceHook = join(sourceRoot, 'source-before.sh')
    await writeFile(sourceHook, '#!/bin/sh\n')
    await chmod(sourceHook, 0o755)
    mocks.docker.mockResolvedValueOnce(JSON.stringify({ 'com.wt.repository': state.repositoryId, 'com.wt.worktree': state.name }))
    mocks.loadConfig.mockResolvedValue({
      copy: [],
      hooks: {
        worktree: {
          before_create: { script: 'echo before' },
        },
        source: {
          before_create: 'source-before.sh',
          after_create: { script: 'echo source after' },
        },
      },
    })
    await expect(resetEnvironment('feature', testRoot, true)).resolves.toBe(true)
    expect(mocks.run.mock.calls.slice(2).map(call => [call[0], call[2]])).toEqual([
      [sourceHook, sourceRoot],
      ['/bin/sh', state.path],
      ['docker', state.path],
      ['/bin/sh', sourceRoot],
    ])
    expect(mocks.run).toHaveBeenLastCalledWith('/bin/sh', ['-c', 'echo source after'], sourceRoot, expect.objectContaining({
      WORKTREE_PATH: state.path,
      WORKTREE_COMPOSE_PROJECT_NAME: state.projectName,
      COMPOSE_PROJECT_NAME: state.sourceProject,
      SOURCE_WORKTREE_PATH: sourceRoot,
    }), true)
  })

  it('rejects a missing source hook before resetting anything', async () => {
    mocks.loadConfig.mockResolvedValue({
      copy: [],
      hooks: {
        source: { after_create: 'missing.sh' },
      },
    })
    await expect(resetEnvironment('feature', testRoot, true)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(mocks.lock).not.toHaveBeenCalled()
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('validates sources and marks failed resets in metadata', async () => {
    mocks.run.mockRejectedValueOnce(new Error('stop failed'))
    await expect(resetEnvironment('feature', testRoot, true)).rejects.toThrow('stop failed')
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', error: 'stop failed' }))
  })
})
