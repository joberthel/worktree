import { randomUUID } from 'node:crypto'
import { link, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { z } from 'zod'
import { WtError } from '../errors.js'
import { reportNote } from '../operations/progress.js'
import { processStart } from './process-start.js'

/*
 * Lock files. A command creates its lock file atomically, records itself as
 * the owner, and removes the file when it is done. A command that is killed
 * leaves its lock behind. Another command takes such a lock over when the
 * owner ran on the same host and its PID no longer runs, or now belongs to a
 * process that started at another time.
 *
 * A takeover replaces the lock only while it holds `<lock>.takeover` and the
 * lock still names the owner it checked. Two commands therefore never both
 * take over the same lock, and a lock that another command has just acquired
 * is never replaced. A command never removes the takeover lock of another
 * one, so a command that is killed while it takes a lock over leaves both
 * behind, for wt unlock to remove.
 */

export type Unlock = () => Promise<void>

const ownerSchema = z.object({
  pid: z.number().int().positive(),
  /** Host the command runs on. wt 1.4.0 and older did not record it. */
  host: z.string().optional(),
  /** When the command started, as an ISO date. */
  started: z.string().optional(),
  /** When its process started, as `processStart` reports it, to tell it from a later process with the same PID. */
  processStart: z.string().optional(),
  /** The command, such as `wt create topic`. */
  command: z.string().optional(),
})

/** What a lock file records about the command that holds it. */
export type LockOwner = z.infer<typeof ownerSchema>

/**
 * Whether the owner of a lock still runs. A lock is stale when its owner has
 * `exited` or its PID was `replaced` by another process. The status is
 * `unknown` when the owner ran on another host, wt 1.4.0 or older took the
 * lock without recording its host, or the lock file does not name an owner.
 */
export type OwnerStatus = 'running' | 'exited' | 'replaced' | 'unknown'

/** A lock file that exists, with its owner. */
export type HeldLock = {
  path: string
  /** The content of the lock file, to tell whether it changed. */
  record: string
  /** The lock of another command that takes this lock over, or was killed while doing so. */
  takeover?: HeldLock
} & ({ owner: LockOwner, status: Exclude<OwnerStatus, 'unknown'> } | { owner?: LockOwner, status: 'unknown' })

/** How messages name a lock. */
export interface LockLabel {
  /** Start of the error when the lock is held, such as `Worktree x is busy: it is locked`. */
  busy: string
  /** The lock in a sentence, such as `the lock of worktree x`. */
  lock: string
  /** The command that removes the lock. */
  unlock: string
}

const started = new Date(Date.now() - process.uptime() * 1000).toISOString()
let ownStart: Promise<string | undefined> | undefined

/** The record of this command in its lock files. */
async function ownRecord() {
  ownStart ??= processStart(process.pid)
  const owner: LockOwner = {
    pid: process.pid,
    host: hostname(),
    started,
    processStart: await ownStart,
    command: [
      'wt',
      ...process.argv.slice(2),
    ].join(' '),
  }
  return `${JSON.stringify(owner)}\n`
}

/** The owner in a lock record, also in the line that wt 1.4.0 and older wrote. */
export function parseOwner(record: string): LockOwner | undefined {
  try {
    return ownerSchema.parse(JSON.parse(record))
  }
  catch {
    const [, pid, started, command] = /^(\d+)(?: \(started ([^)]*)\): (.*))?$/s.exec(record.trim()) ?? []
    return ownerSchema.safeParse({
      pid: Number(pid),
      started,
      command,
    }).data
  }
}

/** The owner as messages show it, such as `PID 123 (wt create topic, started … on host)`. */
export function describeOwner({ pid, host, started, command }: LockOwner) {
  const start = [
    started === undefined
      ? ''
      : `started ${started}`,
    host === undefined
      ? ''
      : `on ${host}`,
  ].filter(Boolean).join(' ')
  const details = [command ?? '', start].filter(Boolean).join(', ')
  return `PID ${pid}${details && ` (${details})`}`
}

async function ownerStatus(owner: LockOwner): Promise<OwnerStatus> {
  if (owner.host !== hostname())
    return 'unknown'
  try {
    process.kill(owner.pid, 0)
  }
  catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'ESRCH')
      return 'exited'
    // EPERM: the process runs under another user.
    if (code !== 'EPERM')
      return 'unknown'
  }
  if (owner.processStart === undefined)
    return 'running'
  const start = await processStart(owner.pid)
  return start === undefined || start === owner.processStart
    ? 'running'
    : 'replaced'
}

/** The content of a lock file, `undefined` when it does not exist, or empty when it cannot be read. */
async function readRecord(path: string) {
  try {
    return await readFile(path, 'utf8')
  }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? undefined
      : ''
  }
}

async function inspectFile(path: string): Promise<HeldLock | undefined> {
  const record = await readRecord(path)
  if (record === undefined)
    return undefined
  const owner = parseOwner(record)
  return owner === undefined
    ? { path, record, status: 'unknown' }
    : {
        path,
        record,
        owner,
        status: await ownerStatus(owner),
      }
}

function takeoverPath(path: string) {
  return `${path}.takeover`
}

/** The lock at `path` with its owner and a takeover of it, or `undefined` when nobody holds it. */
export async function inspectLock(path: string): Promise<HeldLock | undefined> {
  const held = await inspectFile(path)
  return held && { ...held, takeover: await inspectFile(takeoverPath(path)) }
}

function isStale(held: HeldLock): held is HeldLock & { owner: LockOwner, status: 'exited' | 'replaced' } {
  return held.status === 'exited' || held.status === 'replaced'
}

function temporaryPath(path: string) {
  return join(dirname(path), `${randomUUID()}.tmp`)
}

async function removeFile(path: string) {
  await unlink(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  })
}

/** Releases a lock, unless another command owns it by now because wt unlock removed it. */
function release(path: string, record: string): Unlock {
  return async () => {
    if (await readRecord(path) === record)
      await removeFile(path)
  }
}

/** Creates the lock file at `path` atomically, or returns `undefined` when it exists. */
async function claim(path: string, record: string): Promise<Unlock | undefined> {
  const temporary = temporaryPath(path)
  await writeFile(temporary, record, { mode: 0o600, flag: 'wx' })
  try {
    await link(temporary, path)
    return release(path, record)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
      throw error
    return undefined
  }
  finally {
    await unlink(temporary)
  }
}

/** Replaces the stale lock `held` with `record`, unless another command takes it over or it changed. */
async function takeOver(held: HeldLock, record: string) {
  const releaseTakeover = await claim(takeoverPath(held.path), record)
  if (releaseTakeover === undefined)
    return false
  try {
    if (await readRecord(held.path) !== held.record)
      return false
    const temporary = temporaryPath(held.path)
    await writeFile(temporary, record, { mode: 0o600, flag: 'wx' })
    await rename(temporary, held.path)
    return true
  }
  finally {
    await releaseTakeover()
  }
}

/** What to do about a lock that another command holds. */
function advice(held: HeldLock | undefined, { unlock }: LockLabel) {
  if (held === undefined)
    return 'Retry.'
  const remove = `remove the lock with ${unlock}`
  if (held.status === 'running')
    return 'Retry when it exits.'
  if (isStale(held)) {
    if (held.takeover?.status === 'running')
      return 'It no longer runs, and another wt command is taking the lock over. Retry when that command exits.'
    return held.takeover === undefined
      ? 'It no longer runs. Retry.'
      : `It no longer runs, but another command did not finish taking the lock over. Remove the lock with ${unlock}.`
  }
  if (held.owner === undefined)
    return `The lock file does not name its owner. If no wt command holds the lock, ${remove}.`
  if (held.owner.host === undefined)
    return `Retry when it exits. An older wt version took the lock, so wt cannot check whether it still runs. If it does not, ${remove}.`
  return `Retry when it exits. If it no longer runs${held.owner.host === hostname()
    ? ''
    : ` on ${held.owner.host}`}, ${remove}.`
}

/**
 * Creates the lock file at `path` atomically, with this command as its
 * owner. A lock that another command left behind is taken over when that
 * command no longer runs. Fails with `locked` while another command holds
 * the lock.
 */
export async function acquireLock(path: string, label: LockLabel): Promise<Unlock> {
  const record = await ownRecord()
  let held: HeldLock | undefined
  // The lock may be released or taken over while it is inspected, so look again.
  for (let attempt = 0; attempt < 3; attempt++) {
    const unlock = await claim(path, record)
    if (unlock !== undefined)
      return unlock
    held = await inspectLock(path)
    if (held === undefined)
      continue
    if (!isStale(held) || held.takeover !== undefined)
      break
    if (await takeOver(held, record)) {
      reportNote(`Took over ${label.lock} from ${describeOwner(held.owner)}, which no longer runs.`)
      return release(path, record)
    }
  }
  const owner = held?.owner === undefined
    ? ''
    : ` by ${describeOwner(held.owner)}`
  throw new WtError('locked', `${label.busy} at ${path}${owner}. ${advice(held, label)}`)
}

/**
 * Removes a lock that `inspectLock` returned, together with the takeover it
 * found. Fails with `changed` when the lock changed since then, for example
 * because another command took it over.
 */
export async function removeLock(held: HeldLock) {
  const takeover = takeoverPath(held.path)
  if (held.takeover !== undefined && await readRecord(takeover) === held.takeover.record)
    await removeFile(takeover)
  const changed = new WtError('changed', `The lock at ${held.path} changed while waiting. Retry the command.`)
  const releaseTakeover = await claim(takeover, await ownRecord())
  if (releaseTakeover === undefined)
    throw changed
  try {
    const record = await readRecord(held.path)
    if (record !== undefined && record !== held.record)
      throw changed
    await removeFile(held.path)
  }
  finally {
    await releaseTakeover()
  }
}
