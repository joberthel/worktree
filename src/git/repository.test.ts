import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StateStore } from '../state/store.js'
import { git, listBranches, repositoryInfo, resolveExistingBranch, resolveWorktreeDirectory, withRepositoryCache } from './repository.js'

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

function environmentState(base: string, name: string, repositoryRoot?: string) {
  return {
    schemaVersion: 1 as const,
    repositoryId: 'repo',
    repositoryRoot,
    name,
    path: resolve(base, name),
    branch: name,
    sourceWorktreePath: resolve(base, 'checkout'),
    sourceProject: 'source',
    composeFiles: [],
    overridePath: resolve(base, `${name}.compose.yml`),
    projectName: `wt-${name}`,
    volumes: {},
    status: 'ready' as const,
  }
}

describe('repositoryInfo', () => {
  let base: string

  beforeEach(async () => {
    base = await realpath(await mkdtemp(resolve(tmpdir(), 'wt-git-info-')))
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(base, { recursive: true, force: true })
  })

  async function gitIn(cwd: string, ...args: string[]) {
    return (await execFileAsync('git', [
      '-c',
      'user.name=wt',
      '-c',
      'user.email=wt@example.test',
      ...args,
    ], { cwd })).stdout.trim()
  }

  it('asks for a Git checkout outside a repository', async () => {
    vi.stubEnv('GIT_CEILING_DIRECTORIES', base)
    const outside = resolve(base, 'outside')
    await mkdir(outside)
    const failure = repositoryInfo(outside)
    await expect(failure).rejects.toThrow('Run wt from a Git checkout or its repository directory.')
    await expect(failure).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/not a git repository/i),
      },
    })
  })

  it('reports failures other than a missing repository unchanged', async () => {
    await expect(repositoryInfo(resolve(base, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects the Git directory of a checkout that has a work tree', async () => {
    const checkout = resolve(base, 'checkout')
    await execFileAsync('git', ['init', checkout])
    await expect(repositoryInfo(resolve(checkout, '.git'))).rejects.toThrow(/git rev-parse failed/)
  })

  it('finds the main checkout of a separate Git directory from a linked worktree', async () => {
    const checkout = resolve(base, 'checkout')
    const common = resolve(base, 'separate.git')
    const linked = resolve(base, 'linked')
    await execFileAsync('git', [
      'init',
      '--separate-git-dir',
      common,
      checkout,
    ])
    await gitIn(checkout, 'commit', '--allow-empty', '-m', 'initial')
    await gitIn(checkout, 'worktree', 'add', linked)

    // Without a backlink the linked worktree is the best guess.
    await expect(repositoryInfo(linked)).resolves.toEqual({ root: linked, gitCommonDir: common, repositoryRoot: linked })

    await gitIn(checkout, 'config', 'core.worktree', '../checkout')
    await expect(repositoryInfo(linked)).resolves.toMatchObject({ repositoryRoot: checkout })
    await gitIn(checkout, 'config', '--unset', 'core.worktree')

    const store = new StateStore(common)
    await store.save(environmentState(base, 'a-unrecorded'))
    await expect(repositoryInfo(linked)).resolves.toMatchObject({ repositoryRoot: linked })
    await store.save(environmentState(base, 'b-recorded', checkout))
    await expect(repositoryInfo(linked)).resolves.toMatchObject({ repositoryRoot: checkout })
  })
})

describe('withRepositoryCache', () => {
  let base: string
  let checkout: string

  beforeEach(async () => {
    base = await realpath(await mkdtemp(resolve(tmpdir(), 'wt-git-cache-')))
    checkout = resolve(base, 'checkout')
    await execFileAsync('git', ['init', '-q', checkout])
    await execFileAsync('git', [
      '-c',
      'user.name=wt',
      '-c',
      'user.email=wt@example.test',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'initial',
    ], { cwd: checkout })
  })

  afterEach(async () => rm(base, { recursive: true, force: true }))

  it('shares one lookup per directory while the operation runs', async () => {
    const nested = resolve(checkout, 'nested')
    await mkdir(nested)
    const uncached = await repositoryInfo(checkout)
    await expect(repositoryInfo(checkout)).resolves.not.toBe(uncached)
    const [first, concurrent, later, other] = await withRepositoryCache(async () => [
      ...await Promise.all([
        repositoryInfo(checkout),
        repositoryInfo(checkout),
      ]),
      await repositoryInfo(checkout),
      await repositoryInfo(nested),
    ])
    expect(first).toEqual(uncached)
    expect(concurrent).toBe(first)
    expect(later).toBe(first)
    expect(other).toEqual(first)
    expect(other).not.toBe(first)
    await expect(repositoryInfo(checkout)).resolves.not.toBe(first)
  })

  it('does not keep a failed lookup', async () => {
    const later = resolve(base, 'later')
    await withRepositoryCache(async () => {
      await expect(repositoryInfo(later)).rejects.toMatchObject({ code: 'ENOENT' })
      await execFileAsync('git', ['init', '-q', later])
      await expect(repositoryInfo(later)).resolves.toMatchObject({ root: later })
    })
  })

  it('forgets its lookups when a worktree is added or removed', async () => {
    const linked = resolve(base, 'linked')
    await withRepositoryCache(async () => {
      const first = await repositoryInfo(checkout)
      await git(['worktree', 'list'], checkout)
      await expect(repositoryInfo(checkout)).resolves.toBe(first)
      await git(['worktree', 'add', '-q', linked], checkout)
      const added = await repositoryInfo(checkout)
      expect(added).toEqual(first)
      expect(added).not.toBe(first)
      await git(['worktree', 'remove', linked], checkout)
      await expect(repositoryInfo(checkout)).resolves.not.toBe(added)
    })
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

  it('reaches remotes through GIT_SSH when no SSH command is configured', async () => {
    const upstream = resolve(base, 'upstream')
    const log = resolve(base, 'ssh.log')
    const ssh = resolve(base, 'fake-ssh')
    await writeFile(ssh, `#!/bin/sh\necho "$@" >> '${log}'\nfor last; do :; done\nexec sh -c "git \${last#git-}"\n`)
    await chmod(ssh, 0o755)
    const local = resolve(base, 'over-ssh')
    await execFileAsync('git', ['init', '-b', 'main', local])
    await gitIn(local, 'remote', 'add', 'origin', `ssh://wt.invalid${upstream}`)
    vi.stubEnv('GIT_SSH_COMMAND', undefined)
    vi.stubEnv('GIT_SSH', ssh)
    try {
      await expect(resolveExistingBranch('shared', local)).resolves.toEqual({ branch: 'shared', track: 'refs/remotes/origin/shared' })
    }
    finally {
      vi.unstubAllEnvs()
    }
    expect(await readFile(log, 'utf8')).toContain('wt.invalid')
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
