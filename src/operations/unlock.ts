import type { HeldLock } from '../state/lock-file.js'
import type { ConfirmationHandler, ConfirmationRequest } from './confirmation.js'
import process from 'node:process'
import { WtError } from '../errors.js'
import { repositoryInfo } from '../git/repository.js'
import { describeOwner, removeLock } from '../state/lock-file.js'
import { AttachedStore, StateStore } from '../state/store.js'
import { requestConfirmation } from './manage.js'

/**
 * The locks that commands on worktree `name` take, or the repository locks
 * when `name` is `undefined`. Commands on a worktree of a nested repository
 * also lock its host worktree in the host repository, so it is found by
 * either name.
 */
async function heldLocks(name: string | undefined, cwd: string) {
  const { gitCommonDir } = await repositoryInfo(cwd)
  const store = new StateStore(gitCommonDir)
  const attached = await new AttachedStore(gitCommonDir).list()
  let locks: Promise<HeldLock | undefined>[]
  if (name === undefined) {
    const hosts = new Set(attached.map(state => state.host.gitCommonDir))
    locks = [
      store,
      ...[...hosts].map(host => new StateStore(host)),
    ].map(async repository => repository.inspectRepositoryLock())
  }
  else {
    const lower = name.toLowerCase()
    const nested = attached.find(state => state.name.toLowerCase() === lower || state.host.name.toLowerCase() === lower)
    locks = nested === undefined
      ? [
          store.inspectWorktreeLock(name),
        ]
      : [
          store.inspectWorktreeLock(nested.name),
          new StateStore(nested.host.gitCommonDir).inspectWorktreeLock(nested.host.name),
        ]
  }
  return (await Promise.all(locks)).filter(held => held !== undefined)
}

function statusText(held: HeldLock) {
  if (held.status === 'exited' || held.status === 'replaced')
    return 'No longer runs'
  if (held.owner === undefined)
    return 'Unknown: the lock file does not name its owner'
  return held.owner.host === undefined
    ? 'Unknown: an older wt version took the lock'
    : `Unknown: wt cannot check whether it still runs on ${held.owner.host}`
}

function lockDetails(held: HeldLock) {
  const { owner, takeover } = held
  const takeoverOwner = takeover?.owner === undefined
    ? ''
    : ` by ${describeOwner(takeover.owner)}`
  return [
    { label: 'Lock', value: held.path },
    ...(owner === undefined
      ? []
      : [
          {
            label: 'Owner',
            value: describeOwner(owner),
          },
        ]),
    {
      label: 'Status',
      value: statusText(held),
    },
    ...(takeover === undefined
      ? []
      : [
          { label: 'Takeover', value: `${takeover.path}${takeoverOwner}` },
        ]),
  ]
}

function unlockRequest(name: string | undefined, locks: HeldLock[]): ConfirmationRequest {
  const plural = locks.length > 1
    ? 's'
    : ''
  return {
    title: name === undefined
      ? `Remove the repository lock${plural}?`
      : `Remove the lock${plural} of worktree ${name}?`,
    details: locks.flatMap(lockDetails),
    note: 'Remove a lock only when its command no longer runs: two wt commands that change the same worktrees at once can break them.',
    action: 'Remove',
  }
}

/**
 * Removes the lock of worktree `name`, or the repository lock when `name` is
 * `undefined`, that a command left behind when it was killed. Asks first,
 * unless `force` is set, and refuses while the command that holds a lock
 * still runs. Returns whether the locks were removed.
 */
export async function unlockEnvironment(name: string | undefined, cwd: string, force = false, confirm?: ConfirmationHandler) {
  const locks = await heldLocks(name, cwd)
  if (locks.length === 0) {
    throw new WtError('not_locked', name === undefined
      ? 'Worktree operations are not locked.'
      : `Worktree ${name} is not locked.`)
  }
  for (const held of locks.flatMap(lock => [lock, lock.takeover])) {
    if (held?.status === 'running')
      throw new WtError('locked', `The lock at ${held.path} is held by ${describeOwner(held.owner)}, which still runs. Retry when it exits.`)
  }
  if (!force && confirm === undefined && !process.stdin.isTTY)
    throw new WtError('confirmation_required', 'wt unlock requires an interactive terminal or --force. Run it with --dry-run to see what it removes.')
  if (!force && !await requestConfirmation(unlockRequest(name, locks), confirm))
    return false
  for (const held of locks)
    await removeLock(held)
  return true
}
