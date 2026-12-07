import type { ProgressEvent } from './progress.js'
import { execFile, execFileSync } from 'node:child_process'
import { access, mkdir, mkdtemp, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StateStore } from '../state/store.js'
import { discardedPath, removeGitWorktree } from './remove-worktree.js'

const execFileAsync = promisify(execFile)

const deletion = vi.hoisted(() => ({
  check: undefined as (() => Promise<void>) | undefined,
}))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      await deletion.check?.()
      return actual.rm(...args)
    },
  }
})

async function git(args: string[], cwd: string) {
  return (await execFileAsync('git', args, { cwd, encoding: 'utf8' })).stdout.trim()
}

let base: string
let source: string
let worktree: string
let store: StateStore
let events: string[]

function options() {
  return {
    label: 'Removing Git worktree',
    retryName: 'feature',
    progress: (event: ProgressEvent) => events.push(`${event.status} ${event.label}`),
  }
}

async function listed() {
  return (await git(['worktree', 'list', '--porcelain'], source)).includes(`worktree ${worktree}\n`)
}

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'wt-remove-worktree-')))
  source = join(base, 'source')
  worktree = join(base, 'worktrees', 'feature')
  await mkdir(source)
  await git(['init', '--initial-branch', 'main'], source)
  await git([
    '-c',
    'user.name=wt',
    '-c',
    'user.email=wt@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'initial',
  ], source)
  await git([
    'worktree',
    'add',
    '-b',
    'feature',
    worktree,
  ], source)
  await mkdir(join(worktree, 'src', 'nested'), { recursive: true })
  await writeFile(join(worktree, 'src', 'nested', 'file.txt'), 'uncommitted')
  store = new StateStore(join(source, '.git'))
  events = []
  deletion.check = undefined
})

afterEach(async () => {
  deletion.check = undefined
  await rm(base, { recursive: true, force: true })
})

describe('removing a Git worktree', () => {
  it('unregisters the worktree and deletes its directory and uncommitted files, keeping the branch', async () => {
    await removeGitWorktree(store, worktree, source, options())
    await expect(listed()).resolves.toBe(false)
    await expect(access(worktree)).rejects.toThrow('ENOENT')
    await expect(access(discardedPath(worktree))).rejects.toThrow('ENOENT')
    await expect(git(['branch', '--list', 'feature'], source)).resolves.toContain('feature')
    expect(events).toEqual([
      'started Removing Git worktree',
      'completed Removing Git worktree',
      'started Deleting worktree directory',
      'completed Deleting worktree directory',
    ])
  })

  it('releases the repository lock before it deletes the directory', async () => {
    let checked = false
    deletion.check = async () => {
      await (await store.lockRepository(0))()
      checked = true
    }
    await removeGitWorktree(store, worktree, source, options())
    expect(checked).toBe(true)
  })

  it('moves the directory aside as a hidden sibling', () => {
    expect(discardedPath('/repo/worktrees/feature')).toBe('/repo/worktrees/.feature.wt-removed')
  })
})

describe('finishing an interrupted removal', () => {
  it('removes a worktree whose .git file Git already deleted', async () => {
    await unlink(join(worktree, '.git'))
    await expect(git([
      'worktree',
      'remove',
      '--force',
      worktree,
    ], source)).rejects.toThrow('does not exist')
    await removeGitWorktree(store, worktree, source, options())
    await expect(listed()).resolves.toBe(false)
    await expect(access(worktree)).rejects.toThrow('ENOENT')
  })

  it('prunes a worktree that was moved aside but is still registered, then deletes it', async () => {
    await rename(worktree, discardedPath(worktree))
    await removeGitWorktree(store, worktree, source, options())
    await expect(listed()).resolves.toBe(false)
    await expect(access(discardedPath(worktree))).rejects.toThrow('ENOENT')
  })

  it('deletes a directory left over from an earlier removal before moving the worktree aside', async () => {
    await mkdir(join(discardedPath(worktree), 'leftover'), { recursive: true })
    await removeGitWorktree(store, worktree, source, options())
    await expect(listed()).resolves.toBe(false)
    await expect(access(worktree)).rejects.toThrow('ENOENT')
    await expect(access(discardedPath(worktree))).rejects.toThrow('ENOENT')
    expect(events.filter(event => event === 'completed Deleting worktree directory')).toHaveLength(2)
  })

  it('deletes a leftover directory when the worktree is already unregistered', async () => {
    await rename(worktree, discardedPath(worktree))
    await git(['worktree', 'prune'], source)
    await removeGitWorktree(store, worktree, source, options())
    await expect(access(discardedPath(worktree))).rejects.toThrow('ENOENT')
    expect(events).toEqual([
      'started Deleting worktree directory',
      'completed Deleting worktree directory',
    ])
  })
})

describe('refusing to delete what is not a removable worktree', () => {
  it('keeps a directory that Git does not list as a worktree', async () => {
    await git([
      'worktree',
      'remove',
      '--force',
      worktree,
    ], source)
    await mkdir(join(worktree, 'data'), { recursive: true })
    await expect(removeGitWorktree(store, worktree, source, options())).rejects.toThrow(`Unregistered worktree directory still exists at ${worktree}. Move it out of the way and retry wt rm feature.`)
    await expect(access(join(worktree, 'data'))).resolves.toBeUndefined()
  })

  it('keeps a worktree that Git has locked', async () => {
    await git([
      'worktree',
      'lock',
      '--reason',
      'on a removable drive',
      worktree,
    ], source)
    await expect(removeGitWorktree(store, worktree, source, options())).rejects.toThrow(`Git worktree ${worktree} is locked. Run git worktree unlock ${worktree} and retry wt rm feature.`)
    await expect(listed()).resolves.toBe(true)
    await expect(access(join(worktree, 'src', 'nested', 'file.txt'))).resolves.toBeUndefined()
  })

  it('stops when the moved-aside path cannot be checked', async () => {
    const file = join(base, 'file')
    await writeFile(file, '')
    await expect(removeGitWorktree(store, join(file, 'feature'), source, options())).rejects.toThrow('ENOTDIR')
    await expect(listed()).resolves.toBe(true)
  })

  it('stops when Git still lists the worktree after pruning', async () => {
    const progress = (event: ProgressEvent) => {
      if (event.status === 'started' && event.label === 'Removing Git worktree')
        execFileSync('git', ['worktree', 'lock', worktree], { cwd: source })
    }
    await expect(removeGitWorktree(store, worktree, source, {
      ...options(),
      progress,
    })).rejects.toThrow(`Git still lists worktree ${worktree} after pruning. Its directory was moved to ${discardedPath(worktree)}.`)
    await expect(access(join(discardedPath(worktree), 'src', 'nested', 'file.txt'))).resolves.toBeUndefined()
  })
})
