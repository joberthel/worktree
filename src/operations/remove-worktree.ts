import type { StateStore } from '../state/store.js'
import type { ProgressReporter } from './progress.js'
import { lstat, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { git } from '../git/repository.js'
import { runStep } from './progress.js'

export interface RemoveWorktreeOptions {
  /** Labels the step that unregisters the worktree, such as "Removing Git worktree". */
  label: string
  /** The name `wt rm` is retried with, shown in errors. */
  retryName: string
  progress?: ProgressReporter
}

async function present(path: string) {
  try {
    await lstat(path)
    return true
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return false
    throw error
  }
}

/**
 * The attribute lines of the worktree at `target` in the output of
 * `git worktree list --porcelain -z`, or `undefined` when Git does not list it.
 */
function listedWorktree(listing: string, target: string) {
  // Each worktree ends with an empty field; the last one may be cut off.
  const lines = [
    ...listing.split('\0'),
    '',
  ]
  const start = lines.indexOf(`worktree ${target}`)
  if (start === -1)
    return undefined
  return lines.slice(start + 1, lines.indexOf('', start))
}

/**
 * Where the directory of the worktree at `target` is moved before it is
 * deleted. It is a sibling, so the move stays on one file system, and it
 * does not depend on the run, so a retry finds what an interrupted one left.
 */
export function discardedPath(target: string) {
  return join(dirname(target), `.${basename(target)}.wt-removed`)
}

/**
 * Removes the Git worktree at `path` of the repository at `cwd`.
 *
 * While the repository lock is held it only moves the directory aside and
 * prunes the worktree's Git entry. Both are quick however large the worktree
 * is, so removals that run at the same time do not time out waiting for the
 * lock. The directory is deleted after the lock is released.
 *
 * A removal that was interrupted is finished by running this again, also when
 * Git had already deleted the worktree's `.git` file. A directory that Git
 * does not list as a worktree is left alone.
 */
export async function removeGitWorktree(store: StateStore, path: string, cwd: string, { label, retryName, progress }: RemoveWorktreeOptions) {
  const target = await realpath(path).catch(() => resolve(path))
  const discarded = discardedPath(target)
  const deleteDiscarded = async () => {
    if (await present(discarded))
      await runStep(progress, 'Deleting worktree directory', async () => rm(discarded, { recursive: true, force: true }))
  }
  await deleteDiscarded()
  await store.withRepositoryLock(async () => {
    const listed = listedWorktree(await git([
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ], cwd), target)
    if (listed === undefined) {
      if (await present(target))
        throw new Error(`Unregistered worktree directory still exists at ${target}. Move it out of the way and retry wt rm ${retryName}.`)
      return
    }
    if (listed.some(line => line === 'locked' || line.startsWith('locked ')))
      throw new Error(`Git worktree ${target} is locked. Run git worktree unlock ${target} and retry wt rm ${retryName}.`)
    await runStep(progress, label, async () => {
      if (await present(target))
        await rename(target, discarded)
      await git(['worktree', 'prune'], cwd)
    })
    const remaining = await git([
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ], cwd)
    if (listedWorktree(remaining, target) !== undefined)
      throw new Error(`Git still lists worktree ${target} after pruning. Its directory was moved to ${discarded}. Run git worktree prune and retry wt rm ${retryName}.`)
  })
  await deleteDiscarded()
}
