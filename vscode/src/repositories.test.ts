import type { Exec } from './cli.js'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { findMainWorktree, findRepositories } from './repositories.js'

/** Answers `git rev-parse` with the common directory configured for each folder, and fails for the others. */
function gitFor(commonDirs: Record<string, string>) {
  return vi.fn<Exec>(async (_file, _args, cwd) => {
    if (!(cwd in commonDirs))
      throw new Error('fatal: not a git repository')
    return { stdout: `${commonDirs[cwd]}\n`, stderr: '' }
  })
}

describe('findRepositories', () => {
  it('groups worktrees of the same repository and names it after the main checkout', async () => {
    const git = gitFor({
      '/code/shop': '/code/shop/.git',
      '/code/worktrees/feature--login': '/code/shop/.git',
      '/code/api': '/code/api/.git',
    })
    await expect(findRepositories(['/code/worktrees/feature--login', '/code/api', '/code/shop'], git)).resolves.toEqual([
      {
        commonDir: '/code/shop/.git',
        realCommonDir: '/code/shop/.git',
        name: 'shop',
        cwd: '/code/worktrees/feature--login',
        folders: ['/code/worktrees/feature--login', '/code/shop'],
      },
      {
        commonDir: '/code/api/.git',
        realCommonDir: '/code/api/.git',
        name: 'api',
        cwd: '/code/api',
        folders: ['/code/api'],
      },
    ])
    expect(git).toHaveBeenCalledWith('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], '/code/api')
  })

  it('names a repository after the folder when its Git directory is not called .git', async () => {
    const git = gitFor({ '/code/worktrees/review': '/repos/shop.git' })
    await expect(findRepositories(['/code/worktrees/review'], git)).resolves.toEqual([
      {
        commonDir: '/repos/shop.git',
        realCommonDir: '/repos/shop.git',
        name: 'review',
        cwd: '/code/worktrees/review',
        folders: ['/code/worktrees/review'],
      },
    ])
  })

  it('resolves the symbolic links of the Git directory, as wt reports it for linked worktrees', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-repositories-'))
    try {
      await mkdir(join(root, 'real', '.git'), { recursive: true })
      await symlink(join(root, 'real'), join(root, 'link'))
      const [found] = await findRepositories(['/code/plugin'], gitFor({
        '/code/plugin': join(root, 'link', '.git'),
      }))
      expect(found.commonDir).toBe(join(root, 'link', '.git'))
      expect(found.realCommonDir).toBe(await realpath(join(root, 'real', '.git')))
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('leaves out folders outside Git and answers without a directory', async () => {
    const git = gitFor({ '/code/empty': '' })
    await expect(findRepositories(['/notes', '/code/empty'], git)).resolves.toEqual([])
  })
})

describe('findMainWorktree', () => {
  const shop = {
    commonDir: '/code/shop/.git',
    realCommonDir: '/code/shop/.git',
    name: 'shop',
    cwd: '/code/worktrees/feature--login',
    folders: ['/code/worktrees/feature--login'],
  }

  function answer(stdout: string) {
    return vi.fn<Exec>(async () => ({ stdout, stderr: '' }))
  }

  it('takes the first worktree that git worktree list prints, in the folder of the repository', async () => {
    const git = answer('worktree /code/shop\0HEAD 1a2b3c\0branch refs/heads/main\0\0worktree /code/worktrees/feature--login\0HEAD 4d5e6f\0branch refs/heads/feature/login\0\0')
    await expect(findMainWorktree(shop, git)).resolves.toEqual({ path: '/code/shop', bare: false })
    expect(git).toHaveBeenCalledWith('git', [
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ], '/code/worktrees/feature--login')
  })

  it('tells when the repository is bare', async () => {
    await expect(findMainWorktree(shop, answer('worktree /code/shop.git\0bare\0\0'))).resolves.toEqual({ path: '/code/shop.git', bare: true })
  })

  it('finds nothing when Git fails or prints something else', async () => {
    await expect(findMainWorktree(shop, vi.fn<Exec>(async () => {
      throw new Error('fatal: not a git repository')
    }))).resolves.toBeUndefined()
    await expect(findMainWorktree(shop, answer(''))).resolves.toBeUndefined()
  })
})
