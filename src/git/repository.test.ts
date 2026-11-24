import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { repositoryInfo, resolveWorktreeDirectory } from './repository.js'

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
