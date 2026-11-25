import type { ProgressEvent } from './progress.js'
import { access, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createEnvironment, validateCreateInput } from './create.js'

const mocks = vi.hoisted(() => ({
  loadConfig: vi.fn(),
  cloneNamedVolumes: vi.fn(),
  composeArgs: vi.fn((_files, _override, _project, _path, args) => ['compose', ...args]),
  composeFilesForWorktree: vi.fn(async (files: string[]) => files),
  discoverComposeSource: vi.fn(),
  overridePath: vi.fn(() => '/tmp/wt-tests/meta/feature.compose.yml'),
  repositoryIdentifier: vi.fn(() => 'repo-id'),
  worktreeResourceName: vi.fn((name: string) => name.replaceAll('/', '--')),
  writeVolumeOverride: vi.fn(),
  git: vi.fn(),
  repositoryInfo: vi.fn(),
  resolveExistingBranch: vi.fn(),
  resolveWorktreeDirectory: vi.fn(),
  copyConfiguredPaths: vi.fn(),
  run: vi.fn(),
  list: vi.fn(),
  save: vi.fn(),
  lock: vi.fn(),
}))

vi.mock('../config/load.js', () => ({ loadConfig: mocks.loadConfig }))
vi.mock('../docker/compose.js', () => ({
  cloneNamedVolumes: mocks.cloneNamedVolumes,
  composeArgs: mocks.composeArgs,
  composeFilesForWorktree: mocks.composeFilesForWorktree,
  discoverComposeSource: mocks.discoverComposeSource,
  overridePath: mocks.overridePath,
  repositoryIdentifier: mocks.repositoryIdentifier,
  worktreeResourceName: mocks.worktreeResourceName,
  writeVolumeOverride: mocks.writeVolumeOverride,
}))
vi.mock('../git/repository.js', () => ({
  git: mocks.git,
  repositoryInfo: mocks.repositoryInfo,
  resolveExistingBranch: mocks.resolveExistingBranch,
  resolveWorktreeDirectory: mocks.resolveWorktreeDirectory,
}))
vi.mock('../state/store.js', () => ({ StateStore: class { list = mocks.list; save = mocks.save; lock = mocks.lock } }))
vi.mock('./copy-paths.js', () => ({ copyConfiguredPaths: mocks.copyConfiguredPaths }))
vi.mock('./process.js', () => ({ run: mocks.run }))

let root: string
const directories: string[] = []
const target = '/tmp/wt-tests/worktrees/feature'
const hookNames = ['before.sh', 'after.sh']

describe('create operation', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    root = await mkdtemp(join(tmpdir(), 'wt-create-'))
    directories.push(root)
    await mkdir(resolve(root, 'worktrees'), { recursive: true })
    mocks.loadConfig.mockResolvedValue({
      worktrees: { directory: '../worktrees' },
      copy: [],
      hooks: {},
    })
    mocks.discoverComposeSource.mockResolvedValue({
      project: 'source-project',
      workingDir: root,
      files: [
        join(root, 'compose.yml'),
      ],
    })
    mocks.resolveWorktreeDirectory.mockReturnValue('/tmp/wt-tests/worktrees')
    mocks.repositoryInfo.mockResolvedValue({
      root,
      gitCommonDir: resolve(root, '.git'),
      repositoryRoot: root,
    })
    mocks.resolveExistingBranch.mockImplementation(async (branch: string) => ({ branch }))
    mocks.list.mockResolvedValue([])
    mocks.save.mockResolvedValue(undefined)
    mocks.lock.mockResolvedValue(vi.fn())
    mocks.git.mockImplementation(async (args: string[]) => args[0] === 'branch'
      ? ''
      : '')
    mocks.cloneNamedVolumes.mockImplementation(async (_project, _repo, _name, _cwd, _files, options) => {
      await options?.onVolume?.({ db: 'target-db' })
      return { db: 'target-db' }
    })
    mocks.run.mockImplementation(async (command: string, args: string[]) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'add') {
        const branchFlag = args.indexOf('-b')
        const targetPath = branchFlag === -1
          ? args[2]
          : args[branchFlag + 2]
        await mkdir(targetPath, { recursive: true })
        for (const hook of hookNames) {
          await writeFile(resolve(targetPath, hook), '#!/bin/sh\n')
          await chmod(resolve(targetPath, hook), 0o755)
        }
      }
      return ''
    })
  })

  afterEach(async () => {
    await Promise.all(directories.splice(0).map(async path => rm(path, { recursive: true, force: true })))
    await rm('/tmp/wt-tests', { recursive: true, force: true })
  })

  it('accepts normalized names and rejects invalid names or conflicting branch options', () => {
    expect(() => validateCreateInput('feature-login', {})).not.toThrow()
    expect(() => validateCreateInput('feature2', {})).not.toThrow()
    expect(() => validateCreateInput('feature/login', {})).not.toThrow()
    expect(() => validateCreateInput('feature/JIRA-123', {})).not.toThrow()
    expect(() => validateCreateInput('feature..login', {})).toThrow(/segments must not/)
    expect(() => validateCreateInput('../escape', {})).toThrow(/Name must be/)
    expect(() => validateCreateInput('feature/../escape', {})).toThrow(/Name must be/)
    expect(() => validateCreateInput('feature', { branch: 'topic', from: 'main' })).toThrow(/cannot be used together/)
  })

  it('keeps slash-separated branch names in flat worktree directories', async () => {
    const result = await createEnvironment('feature/login', {}, root)
    expect(result).toEqual({
      path: '/tmp/wt-tests/worktrees/feature--login',
      projectName: 'wt-repo-id-feature--login',
    })
    await expect(access(result.path)).resolves.toBeUndefined()
    await expect(access('/tmp/wt-tests/worktrees/feature/login')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not create a path inside an existing managed worktree', async () => {
    const existingState = {
      name: 'feature',
      path: '/tmp/wt-tests/worktrees',
    }
    mocks.list.mockResolvedValueOnce([existingState])
    await expect(createEnvironment('feature/login', {}, root)).rejects.toThrow(/inside managed worktree feature/)
  })

  it('rejects two names that normalize to the same flat directory', async () => {
    mocks.list.mockResolvedValueOnce([
      {
        name: 'legacy',
        path: '/tmp/wt-tests/worktrees/feature--login',
      },
    ])
    await expect(createEnvironment('feature/login', {}, root)).rejects.toThrow(/same directory as managed worktree legacy/)
  })

  it('creates a worktree from HEAD, clones data, runs hooks in order and saves ready metadata', async () => {
    await writeFile(resolve(root, 'seed.txt'), 'seed')
    mocks.composeFilesForWorktree.mockResolvedValueOnce([
      join(target, 'compose.override.yml'),
    ])
    mocks.discoverComposeSource.mockResolvedValueOnce({
      project: 'managed-source',
      workingDir: root,
      files: [
        join(root, 'compose.yml'),
      ],
      sourceVolumes: { db: 'source-db' },
    })
    mocks.loadConfig.mockResolvedValue({
      worktrees: { directory: '../worktrees' },
      copy: ['seed.txt'],
      hooks: {
        worktree: { before_create: hookNames[0], after_create: hookNames[1] },
      },
    })
    const result = await createEnvironment('feature', {}, root)
    expect(result).toEqual({ path: target, projectName: 'wt-repo-id-feature' })
    expect(mocks.run.mock.calls.map(call => call[0] === 'docker'
      ? call[1].at(-2)
      : call[0] === 'chmod'
        ? 'chmod'
        : call[0].split('/').at(-1))).toEqual([
      'git',
      'chmod',
      hookNames[0],
      'up',
      hookNames[1],
    ])
    expect(mocks.run).toHaveBeenCalledWith(resolve(target, hookNames[0]), [], target, expect.objectContaining({
      WORKTREE_NAME: 'feature',
      WORKTREE_PATH: target,
      COMPOSE_PROJECT_NAME: 'wt-repo-id-feature',
      SOURCE_WORKTREE_PATH: root,
    }), true)
    expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'ready',
      volumes: { db: 'target-db' },
    }))
    expect(mocks.lock).toHaveBeenCalledWith('feature')
    expect(mocks.cloneNamedVolumes).toHaveBeenCalledWith('managed-source', 'repo-id', 'feature', root, [
      join(root, 'compose.yml'),
    ], expect.objectContaining({
      sourceVolumes: { db: 'source-db' },
    }))
    expect(mocks.composeArgs).toHaveBeenCalledWith([
      join(target, 'compose.override.yml'),
    ], expect.any(String), 'wt-repo-id-feature', target, ['up', '-d'])
  })

  it('runs inline hooks through the shell before and after Compose startup', async () => {
    const before = 'printf before'
    const after = 'printf after'
    mocks.loadConfig.mockResolvedValue({
      worktrees: { directory: '../worktrees' },
      copy: [],
      hooks: {
        worktree: {
          before_create: { script: before },
          after_create: { script: after },
        },
      },
    })
    const progressEvents: ProgressEvent[] = []
    await createEnvironment('feature', {}, root, event => progressEvents.push(event))
    const calls = mocks.run.mock.calls
    const beforeIndex = calls.findIndex(call => call[0] === '/bin/sh' && Array.isArray(call[1]) && call[1].includes(before))
    const composeIndex = calls.findIndex(call => call[0] === 'docker' && Array.isArray(call[1]) && call[1].includes('up'))
    const afterIndex = calls.findIndex(call => call[0] === '/bin/sh' && Array.isArray(call[1]) && call[1].includes(after))
    expect(beforeIndex).toBeGreaterThan(-1)
    expect(composeIndex).toBeGreaterThan(beforeIndex)
    expect(afterIndex).toBeGreaterThan(composeIndex)
    expect(calls[composeIndex]).toMatchObject([
      'docker',
      expect.any(Array),
      target,
      expect.any(Object),
      false,
      expect.any(Function),
    ])
    const composeOutput = calls[composeIndex][5] as (text: string, stream: 'stdout' | 'stderr') => void
    composeOutput('Container started\n', 'stdout')
    expect(progressEvents).toContainEqual({
      label: 'Starting Docker Compose services',
      status: 'log',
      text: 'Container started\n',
      stream: 'stdout',
    })
    expect(progressEvents).toContainEqual({ label: 'Running worktree.before_create hook (inline script)', status: 'started' })
    expect(progressEvents).toContainEqual({ label: 'Running worktree.before_create hook (inline script)', status: 'completed' })
    expect(progressEvents).toContainEqual({ label: 'Running worktree.after_create hook (inline script)', status: 'started' })
    expect(calls[beforeIndex]).toMatchObject([
      '/bin/sh',
      ['-c', before],
      target,
      expect.any(Object),
      false,
      expect.any(Function),
    ])
  })

  it('runs source hooks in the originating checkout around the worktree hooks', async () => {
    await writeFile(resolve(root, 'source-before.sh'), '#!/bin/sh\n')
    await chmod(resolve(root, 'source-before.sh'), 0o755)
    mocks.loadConfig.mockResolvedValue({
      worktrees: { directory: '../worktrees' },
      copy: [],
      hooks: {
        worktree: {
          before_create: hookNames[0],
          after_create: hookNames[1],
        },
        source: {
          before_create: 'source-before.sh',
          after_create: { script: 'printf source-after' },
        },
      },
    })
    await createEnvironment('feature', {}, root)
    expect(mocks.run.mock.calls.slice(2).map(call => [call[0], call[2]])).toEqual([
      [
        resolve(root, 'source-before.sh'),
        root,
      ],
      [
        resolve(target, hookNames[0]),
        target,
      ],
      ['docker', target],
      [
        resolve(target, hookNames[1]),
        target,
      ],
      ['/bin/sh', root],
    ])
    expect(mocks.run).toHaveBeenLastCalledWith('/bin/sh', ['-c', 'printf source-after'], root, expect.objectContaining({
      WORKTREE_NAME: 'feature',
      WORKTREE_PATH: target,
      WORKTREE_COMPOSE_PROJECT_NAME: 'wt-repo-id-feature',
      COMPOSE_PROJECT_NAME: 'source-project',
      SOURCE_COMPOSE_PROJECT_NAME: 'source-project',
      SOURCE_WORKTREE_PATH: root,
    }), true)
  })

  it('rejects a missing source hook before creating the worktree', async () => {
    mocks.loadConfig.mockResolvedValue({
      worktrees: { directory: '../worktrees' },
      copy: [],
      hooks: {
        source: { before_create: 'missing.sh' },
      },
    })
    await expect(createEnvironment('feature', {}, root)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(mocks.lock).not.toHaveBeenCalled()
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('creates a tracking local branch when --branch names a remote branch', async () => {
    mocks.resolveExistingBranch.mockResolvedValue({ branch: 'feature/login', track: 'origin/feature/login' })
    await createEnvironment('review', { branch: 'origin/feature/login' }, root)
    expect(mocks.resolveExistingBranch).toHaveBeenCalledWith('origin/feature/login', root)
    expect(mocks.run).toHaveBeenCalledWith('git', [
      'worktree',
      'add',
      '--track',
      '-b',
      'feature/login',
      '/tmp/wt-tests/worktrees/review',
      'origin/feature/login',
    ], root)
    expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'review', branch: 'feature/login', status: 'ready' }))
  })

  it('stops before locking when --branch cannot be resolved', async () => {
    mocks.resolveExistingBranch.mockRejectedValue(new Error('Branch nope was not found locally or on a remote.'))
    await expect(createEnvironment('feature', { branch: 'nope' }, root)).rejects.toThrow('was not found')
    expect(mocks.lock).not.toHaveBeenCalled()
  })

  it('uses an existing local branch and refuses to create an already existing branch', async () => {
    await createEnvironment('feature', { branch: 'topic/feature' }, root)
    expect(mocks.run).toHaveBeenCalledWith('git', [
      'worktree',
      'add',
      target,
      'topic/feature',
    ], root)

    await rm(target, { recursive: true, force: true })
    mocks.git.mockImplementation(async (args: string[]) => args[0] === 'branch'
      ? 'feature'
      : '')
    await expect(createEnvironment('feature', {}, root)).rejects.toThrow('already exists; use --branch')
  })

  it('rejects managed names, occupied targets, missing copy sources, and existing worktree targets before locking', async () => {
    mocks.list.mockResolvedValue([
      { name: 'feature' },
    ])
    await expect(createEnvironment('feature', {}, root)).rejects.toThrow('already managed')
    mocks.list.mockResolvedValue([])

    await mkdir(target, { recursive: true })
    await expect(createEnvironment('feature', {}, root)).rejects.toThrow('Target already exists')
    await rm(target, { recursive: true, force: true })

    mocks.loadConfig.mockResolvedValue({
      worktrees: { directory: '../worktrees' },
      copy: ['missing'],
      hooks: {},
    })
    await expect(createEnvironment('feature', {}, root)).rejects.toThrow('ENOENT')
    mocks.loadConfig.mockResolvedValue({
      worktrees: { directory: '../worktrees' },
      copy: [],
      hooks: {},
    })

    mocks.git.mockImplementation(async () => `worktree ${target}\n`)
    await expect(createEnvironment('feature', {}, root)).rejects.toThrow('Git worktree already exists')
    expect(mocks.lock).not.toHaveBeenCalled()
  })

  it('creates a new branch from the requested reference and preserves partial failures before worktree creation', async () => {
    await createEnvironment('feature', { from: 'main' }, root)
    expect(mocks.run).toHaveBeenCalledWith('git', [
      'worktree',
      'add',
      '-b',
      'feature',
      target,
      'main',
    ], root)

    await rm(target, { recursive: true, force: true })
    mocks.run.mockRejectedValueOnce(new Error('git add failed'))
    await expect(createEnvironment('feature', {}, root)).rejects.toThrow('git add failed')
    expect(mocks.save).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }))
  })

  it('records a failed partial environment without deleting its worktree', async () => {
    mocks.run.mockImplementation(async (command: string, args: string[]) => {
      if (command === 'git' && args[0] === 'worktree')
        await mkdir(target, { recursive: true })
      if (command === 'docker' && args.at(-2) === 'up')
        throw new Error('compose startup failed')
      return ''
    })
    await expect(createEnvironment('feature', {}, root)).rejects.toThrow('compose startup failed')
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', error: 'compose startup failed' }))
    expect(mocks.run).not.toHaveBeenCalledWith('git', [
      'worktree',
      'remove',
      '--force',
      target,
    ], expect.anything())
  })
})
