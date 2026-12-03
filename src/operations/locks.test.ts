import type { EnvironmentState, StateStore } from '../state/store.js'
import type { Lock } from './locks.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sourceLock, withLocks, worktreeLock } from './locks.js'
import { withOperationSignal } from './process.js'

let events: string[]

beforeEach(() => {
  events = []
})

/** A lock that records when it is acquired and released. */
function lock(name: string): Lock {
  return async () => {
    events.push(`lock ${name}`)
    return async () => {
      events.push(`unlock ${name}`)
    }
  }
}

/** A store with the given worktrees and only the methods the locks use. */
function storeWith(...worktrees: Array<Pick<EnvironmentState, 'name' | 'projectName'>>) {
  const unlock = vi.fn()
  const lockWorktree = vi.fn<StateStore['lockWorktree']>(async () => unlock)
  const store = {
    list: async () => worktrees,
    lockWorktree,
  } as unknown as StateStore
  return { store, lockWorktree, unlock }
}

describe('running work under locks', () => {
  it('acquires the locks in order and releases them in reverse order', async () => {
    await expect(withLocks([
      lock('a'),
      lock('b'),
      lock('c'),
    ], async () => {
      events.push('work')
      return 'done'
    })).resolves.toBe('done')
    expect(events).toEqual([
      'lock a',
      'lock b',
      'lock c',
      'work',
      'unlock c',
      'unlock b',
      'unlock a',
    ])
  })

  it('releases the acquired locks when a later lock fails', async () => {
    const busy = new Error('Worktree b is busy.')
    const work = vi.fn()
    await expect(withLocks([
      lock('a'),
      async () => {
        throw busy
      },
      lock('c'),
    ], work)).rejects.toBe(busy)
    expect(events).toEqual(['lock a', 'unlock a'])
    expect(work).not.toHaveBeenCalled()
  })

  it('releases the locks when the work fails', async () => {
    const failure = new Error('setup failed')
    await expect(withLocks([
      lock('a'),
      lock('b'),
    ], async () => {
      events.push('work')
      throw failure
    })).rejects.toBe(failure)
    expect(events).toEqual([
      'lock a',
      'lock b',
      'work',
      'unlock b',
      'unlock a',
    ])
  })

  it('skips a lock that has nothing to lock', async () => {
    const nothing = vi.fn(async () => undefined)
    await withLocks([
      lock('a'),
      nothing,
      lock('c'),
    ], async () => {
      events.push('work')
    })
    expect(nothing).toHaveBeenCalledOnce()
    expect(events).toEqual([
      'lock a',
      'lock c',
      'work',
      'unlock c',
      'unlock a',
    ])
  })

  it('releases the locks without running the work when the operation is interrupted', async () => {
    const controller = new AbortController()
    const interrupted = new Error('interrupted')
    controller.abort(interrupted)
    const work = vi.fn()
    await expect(withOperationSignal(controller.signal, async () => withLocks([
      lock('a'),
      lock('b'),
    ], work))).rejects.toBe(interrupted)
    expect(work).not.toHaveBeenCalled()
    expect(events).toEqual([
      'lock a',
      'lock b',
      'unlock b',
      'unlock a',
    ])
  })
})

describe('worktree and source locks', () => {
  it('locks the worktree only when the lock is acquired', async () => {
    const { store, lockWorktree, unlock } = storeWith()
    const acquire = worktreeLock(store, 'topic')
    expect(lockWorktree).not.toHaveBeenCalled()
    await expect(acquire()).resolves.toBe(unlock)
    expect(lockWorktree).toHaveBeenCalledExactlyOnceWith('topic')
  })

  it('locks nothing when the source is not a managed worktree, such as the main checkout', async () => {
    const { store, lockWorktree } = storeWith({ name: 'other', projectName: 'wt-repo-other' })
    await expect(sourceLock(store, 'repo', 'topic')()).resolves.toBeUndefined()
    expect(lockWorktree).not.toHaveBeenCalled()
  })

  it('locks nothing when the source is the worktree itself, whatever the case of its name', async () => {
    const { store, lockWorktree } = storeWith({ name: 'Topic', projectName: 'wt-repo-topic' })
    await expect(sourceLock(store, 'wt-repo-topic', 'topic')()).resolves.toBeUndefined()
    expect(lockWorktree).not.toHaveBeenCalled()
  })

  it('locks the managed worktree that runs the source project', async () => {
    const { store, lockWorktree, unlock } = storeWith(
      { name: 'other', projectName: 'wt-repo-other' },
      { name: 'parent', projectName: 'wt-repo-parent' },
    )
    await expect(sourceLock(store, 'wt-repo-parent', 'topic')()).resolves.toBe(unlock)
    expect(lockWorktree).toHaveBeenCalledExactlyOnceWith('parent')
  })
})
