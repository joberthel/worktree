import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listBranches, repositoryInfo, resolveExistingBranch, resolveWorktreeDirectory } from './repository.js'

const execFileAsync = promisify(execFile)

describe('resolveWorktreeDirectory', () => {
  it('resolves the configured relative path from the main repository root', () => {
    expect(resolveWorktreeDirectory('../worktrees', '/repo')).toBe(resolve('/repo', '../worktrees'))
  })

  it('keeps absolute directories stable', () => {
    expect(resolveWorktreeDirectory('/tmp/worktrees', '/repo')).toBe('/tmp/worktrees')
  })

  it('resolves the shared Git directory correctly from a nested folder', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'wt-git-test-'))
    try {
      await execFileAsync('git', ['init', root])
      const canonicalRoot = await realpath(root)
      const nested = resolve(root, 'nested', 'folder')
      await mkdir(nested, { recursive: true })
      await expect(repositoryInfo(nested)).resolves.toEqual({
        root: canonicalRoot,
        gitCommonDir: resolve(canonicalRoot, '.git'),
        repositoryRoot: canonicalRoot,
      })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('uses the checkout of a submodule and keeps distinct Git directory identities', async () => {
    const base = await realpath(await mkdtemp(resolve(tmpdir(), 'wt-submodule-')))
    try {
      const dependency = resolve(base, 'dependency')
      const parent = resolve(base, 'parent')
      const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
      await execFileAsync('git', ['init', dependency], { env })
      await execFileAsync('git', [
        '-c',
        'user.name=wt',
        '-c',
        'user.email=wt@example.test',
        'commit',
        '--allow-empty',
        '-m',
        'fixture',
      ], { cwd: dependency, env })
      await execFileAsync('git', ['init', parent], { env })
      await execFileAsync('git', [
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        dependency,
        'sub',
      ], { cwd: parent, env })
      const sub = resolve(parent, 'sub')
      const info = await repositoryInfo(sub)
      expect(info).toEqual({
        root: sub,
        gitCommonDir: resolve(parent, '.git/modules/sub'),
        repositoryRoot: sub,
      })
      expect(resolveWorktreeDirectory('../worktrees', info.repositoryRoot)).toBe(resolve(parent, 'worktrees'))
    }
    finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('uses the main checkout for a separate Git directory and the parent for a bare repo', async () => {
    const base = await realpath(await mkdtemp(resolve(tmpdir(), 'wt-git-layouts-')))
    try {
      const checkout = resolve(base, 'checkout')
      const common = resolve(base, 'separate.git')
      const bare = resolve(base, 'bare.git')
      await execFileAsync('git', [
        'init',
        '--separate-git-dir',
        common,
        checkout,
      ])
      await execFileAsync('git', ['init', '--bare', bare])
      expect(await repositoryInfo(checkout)).toEqual({ root: checkout, repositoryRoot: checkout, gitCommonDir: common })
      expect(await repositoryInfo(bare)).toEqual({ root: bare, repositoryRoot: base, gitCommonDir: bare })
    }
    finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('resolves an absolute Git common directory', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'wt-git-absolute-'))
    const oldGitDir = process.env.GIT_DIR
    const oldWorkTree = process.env.GIT_WORK_TREE
    try {
      await execFileAsync('git', ['init', root])
      process.env.GIT_DIR = resolve(root, '.git')
      process.env.GIT_WORK_TREE = root
      const canonicalRoot = await realpath(root)
      await expect(repositoryInfo(root)).resolves.toEqual({
        root: canonicalRoot,
        gitCommonDir: resolve(canonicalRoot, '.git'),
        repositoryRoot: canonicalRoot,
      })
    }
    finally {
      if (oldGitDir === undefined)
        delete process.env.GIT_DIR
      else
        process.env.GIT_DIR = oldGitDir
      if (oldWorkTree === undefined)
        delete process.env.GIT_WORK_TREE
      else
        process.env.GIT_WORK_TREE = oldWorkTree
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('resolveExistingBranch', () => {
  let base: string
  let clone: string

  async function gitIn(cwd: string, ...args: string[]) {
    await execFileAsync('git', [
      '-c',
      'user.name=wt',
      '-c',
      'user.email=wt@example.test',
      ...args,
    ], { cwd })
  }

  beforeEach(async () => {
    base = await mkdtemp(resolve(tmpdir(), 'wt-git-branches-'))
    const upstream = resolve(base, 'upstream')
    clone = resolve(base, 'clone')
    await execFileAsync('git', ['init', '-b', 'main', upstream])
    await gitIn(upstream, 'commit', '--allow-empty', '-m', 'initial')
    await gitIn(upstream, 'branch', 'feature/login')
    await gitIn(upstream, 'branch', 'shared')
    await execFileAsync('git', ['clone', upstream, clone])
    await gitIn(clone, 'branch', 'local-only')
  })

  afterEach(async () => rm(base, { recursive: true, force: true }))

  it('keeps a local branch as it is', async () => {
    await expect(resolveExistingBranch('local-only', clone)).resolves.toEqual({ branch: 'local-only' })
  })

  it('tracks an explicit remote branch under its local name', async () => {
    await expect(resolveExistingBranch('origin/feature/login', clone)).resolves.toEqual({
      branch: 'feature/login',
      track: 'refs/remotes/origin/feature/login',
    })
  })

  it('reuses the local branch when an explicit remote branch is already checked out locally', async () => {
    await gitIn(clone, 'branch', 'feature/login', 'origin/feature/login')
    await expect(resolveExistingBranch('origin/feature/login', clone)).resolves.toEqual({ branch: 'feature/login' })
  })

  it('finds a bare name on the only remote that has it', async () => {
    await expect(resolveExistingBranch('shared', clone)).resolves.toEqual({ branch: 'shared', track: 'refs/remotes/origin/shared' })
  })

  it('asks for a remote when several have the branch', async () => {
    await gitIn(clone, 'remote', 'add', 'fork', resolve(base, 'upstream'))
    await gitIn(clone, 'fetch', 'fork')
    await expect(resolveExistingBranch('shared', clone)).rejects.toThrow('exists on several remotes; use --branch with one of fork/shared, origin/shared.')
    await expect(resolveExistingBranch('fork/shared', clone)).resolves.toEqual({ branch: 'shared', track: 'refs/remotes/fork/shared' })
  })

  it('fetches a branch that was pushed after the last fetch', async () => {
    const upstream = resolve(base, 'upstream')
    await gitIn(upstream, 'branch', 'pushed-later')
    await expect(resolveExistingBranch('origin/pushed-later', clone)).resolves.toEqual({ branch: 'pushed-later', track: 'refs/remotes/origin/pushed-later' })
    await gitIn(clone, 'show-ref', '--verify', 'refs/remotes/origin/pushed-later')
    await gitIn(upstream, 'branch', 'local-only')
    await gitIn(upstream, 'branch', 'second-later')
    await gitIn(clone, 'branch', 'second-later')
    await expect(resolveExistingBranch('origin/second-later', clone)).resolves.toEqual({ branch: 'second-later' })
  })

  it('fetches a branch into a shallow single-branch clone and keeps it trackable', async () => {
    const upstream = resolve(base, 'upstream')
    await gitIn(upstream, 'switch', 'feature/login')
    await gitIn(upstream, 'commit', '--allow-empty', '-m', 'first')
    await gitIn(upstream, 'commit', '--allow-empty', '-m', 'second')
    const shallow = resolve(base, 'shallow')
    await execFileAsync('git', [
      'clone',
      '--depth=1',
      '--branch',
      'main',
      `file://${upstream}`,
      shallow,
    ])
    await expect(resolveExistingBranch('feature/login', shallow)).resolves.toEqual({ branch: 'feature/login', track: 'refs/remotes/origin/feature/login' })
    const { stdout: depth } = await execFileAsync('git', ['rev-list', '--count', 'origin/feature/login'], { cwd: shallow })
    expect(depth.trim()).toBe('3')
    await gitIn(shallow, 'worktree', 'add', '--track', '-b', 'feature/login', resolve(base, 'shallow-worktree'), 'origin/feature/login')
    const { stdout: upstreamRef } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'feature/login@{upstream}'], { cwd: shallow })
    expect(upstreamRef.trim()).toBe('origin/feature/login')
  })

  it('preserves existing shallow history when an unfetched branch points to a known tip', async () => {
    const upstream = resolve(base, 'upstream')
    await gitIn(upstream, 'commit', '--allow-empty', '-m', 'second')
    await gitIn(upstream, 'commit', '--allow-empty', '-m', 'third')
    const shallow = resolve(base, 'known-tip')
    await execFileAsync('git', [
      'clone',
      '--depth=2',
      '--branch',
      'main',
      `file://${upstream}`,
      shallow,
    ])
    await gitIn(upstream, 'branch', 'same-tip')
    await expect(resolveExistingBranch('same-tip', shallow)).resolves.toMatchObject({ track: 'refs/remotes/origin/same-tip' })
    const { stdout } = await execFileAsync('git', ['rev-list', '--count', 'main'], { cwd: shallow })
    expect(stdout.trim()).toBe('2')
  })

  it('asks for a remote when several unfetched remotes have the branch', async () => {
    const upstream = resolve(base, 'upstream')
    await gitIn(upstream, 'branch', 'pushed-later')
    await gitIn(clone, 'remote', 'add', 'fork', upstream)
    await expect(resolveExistingBranch('pushed-later', clone)).rejects.toThrow('use --branch with one of fork/pushed-later, origin/pushed-later.')
    await gitIn(clone, 'config', '--unset-all', 'remote.fork.fetch')
    await expect(resolveExistingBranch('fork/pushed-later', clone)).resolves.toEqual({ branch: 'pushed-later', track: 'refs/remotes/fork/pushed-later' })
  })

  it('reports branches that exist nowhere', async () => {
    await expect(resolveExistingBranch('missing', clone)).rejects.toThrow('Branch missing was not found locally or on a reachable remote.')
    await expect(resolveExistingBranch('origin/missing', clone)).rejects.toThrow('was not found')
  })
})

describe('listBranches', () => {
  it('lists local and remote branches without the remote HEAD alias', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'wt-branches-'))
    try {
      const git = async (...args: string[]) => execFileAsync('git', [
        '-c',
        'user.name=wt',
        '-c',
        'user.email=wt@example.com',
        ...args,
      ], { cwd: root })
      await git('init', '-q', '-b', 'main')
      await git('commit', '-q', '--allow-empty', '-m', 'init')
      await git('branch', 'feature/login')
      await git('update-ref', 'refs/remotes/origin/topic', 'HEAD')
      await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/topic')
      await expect(listBranches(root)).resolves.toEqual(['feature/login', 'main', 'origin/topic'])
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
