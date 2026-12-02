import type { StateStore, Unlock } from '../state/store.js'
import { checkInterrupted } from './process.js'

/** Acquires a lock, or returns `undefined` when nothing needs locking. */
export type Lock = () => Promise<Unlock | undefined>

/**
 * Acquires the locks in order, runs `work` while they are held, and releases
 * them in reverse order, also when `work` or a later lock fails.
 */
export async function withLocks<T>([lock, ...rest]: Lock[], work: () => Promise<T>): Promise<T> {
  if (lock === undefined) {
    checkInterrupted()
    return work()
  }
  const unlock = await lock()
  try {
    return await withLocks(rest, work)
  }
  finally { await unlock?.() }
}

/** Lock of the worktree `name`. */
export function worktreeLock(store: StateStore, name: string): Lock {
  return async () => store.lockWorktree(name)
}

/**
 * Lock of the managed worktree that runs the Compose project `sourceProject`,
 * so it is not removed or reset while `name` copies its volumes and files.
 * Nothing is locked when the source is not a managed worktree, such as the
 * main checkout.
 */
export function sourceLock(store: StateStore, sourceProject: string, name: string): Lock {
  return async () => {
    const source = (await store.list()).find(item => item.projectName === sourceProject)
    return source === undefined || source.name.toLowerCase() === name.toLowerCase()
      ? undefined
      : store.lockWorktree(source.name)
  }
}
