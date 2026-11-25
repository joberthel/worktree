import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { repositoryInfo, resolveExistingBranch, resolveWorktreeDirectory } from './repository.js'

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
      track: 'origin/feature/login',
    })
  })

  it('reuses the local branch when an explicit remote branch is already checked out locally', async () => {
    await gitIn(clone, 'branch', 'feature/login', 'origin/feature/login')
    await expect(resolveExistingBranch('origin/feature/login', clone)).resolves.toEqual({ branch: 'feature/login' })
  })

  it('finds a bare name on the only remote that has it', async () => {
    await expect(resolveExistingBranch('shared', clone)).resolves.toEqual({ branch: 'shared', track: 'origin/shared' })
  })

  it('asks for a remote when several have the branch', async () => {
    await gitIn(clone, 'remote', 'add', 'fork', resolve(base, 'upstream'))
    await gitIn(clone, 'fetch', 'fork')
    await expect(resolveExistingBranch('shared', clone)).rejects.toThrow('exists on several remotes; use --branch with one of fork/shared, origin/shared.')
    await expect(resolveExistingBranch('fork/shared', clone)).resolves.toEqual({ branch: 'shared', track: 'fork/shared' })
  })

  it('fetches a branch that was pushed after the last fetch', async () => {
    const upstream = resolve(base, 'upstream')
    await gitIn(upstream, 'branch', 'pushed-later')
    await expect(resolveExistingBranch('origin/pushed-later', clone)).resolves.toEqual({ branch: 'pushed-later', track: 'origin/pushed-later' })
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
    await expect(resolveExistingBranch('feature/login', shallow)).resolves.toEqual({ branch: 'feature/login', track: 'origin/feature/login' })
    const { stdout: depth } = await execFileAsync('git', ['rev-list', '--count', 'origin/feature/login'], { cwd: shallow })
    expect(depth.trim()).toBe('1')
    await gitIn(shallow, 'worktree', 'add', '--track', '-b', 'feature/login', resolve(base, 'shallow-worktree'), 'origin/feature/login')
    const { stdout: upstreamRef } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'feature/login@{upstream}'], { cwd: shallow })
    expect(upstreamRef.trim()).toBe('origin/feature/login')
  })

  it('asks for a remote when several unfetched remotes have the branch', async () => {
    const upstream = resolve(base, 'upstream')
    await gitIn(upstream, 'branch', 'pushed-later')
    await gitIn(clone, 'remote', 'add', 'fork', upstream)
    await expect(resolveExistingBranch('pushed-later', clone)).rejects.toThrow('use --branch with one of fork/pushed-later, origin/pushed-later.')
    await gitIn(clone, 'config', '--unset-all', 'remote.fork.fetch')
    await expect(resolveExistingBranch('fork/pushed-later', clone)).resolves.toEqual({ branch: 'pushed-later', track: 'fork/pushed-later' })
  })

  it('reports branches that exist nowhere', async () => {
    await expect(resolveExistingBranch('missing', clone)).rejects.toThrow('Branch missing was not found locally or on a reachable remote.')
    await expect(resolveExistingBranch('origin/missing', clone)).rejects.toThrow('was not found')
  })
})
