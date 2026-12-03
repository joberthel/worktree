import type { Exec } from './cli.js'
import { describe, expect, it, vi } from 'vitest'
import { findRepositories } from './repositories.js'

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
        name: 'shop',
        cwd: '/code/worktrees/feature--login',
        folders: ['/code/worktrees/feature--login', '/code/shop'],
      },
      {
        commonDir: '/code/api/.git',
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
        name: 'review',
        cwd: '/code/worktrees/review',
        folders: ['/code/worktrees/review'],
      },
    ])
  })

  it('leaves out folders outside Git and answers without a directory', async () => {
    const git = gitFor({ '/code/empty': '' })
    await expect(findRepositories(['/notes', '/code/empty'], git)).resolves.toEqual([])
  })
})
