import { randomUUID } from 'node:crypto'
import { link, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { WtError } from '../errors.js'
import { currentSignal } from '../operations/process.js'
import { writeAtomicFile } from './atomic-file.js'

const status = z.enum([
  'creating',
  'ready',
  'resetting',
  'removing',
  'failed',
])

const stateSchema = z.object({
  schemaVersion: z.literal(1),
  repositoryId: z.string(),
  repositoryRoot: z.string().optional(),
  name: z.string(),
  path: z.string(),
  /** Checked-out branch, or an empty string for a detached checkout. */
  branch: z.string(),
  sourceWorktreePath: z.string(),
  sourceProject: z.string(),
  configurationPath: z.string().nullable().optional(),
  composeFiles: z.array(z.string()),
  overridePath: z.string(),
  projectName: z.string(),
  volumes: z.record(z.string(), z.string()),
  retiredVolumes: z.array(z.string()).optional(),
  /** Worktree of another repository that is nested in this environment and owns it. */
  attachment: z.object({
    gitCommonDir: z.string(),
    name: z.string(),
    path: z.string(),
  }).optional(),
  status,
  error: z.string().optional(),
})

const attachedSchema = z.object({
  schemaVersion: z.literal(1),
  name: z.string(),
  path: z.string(),
  branch: z.string(),
  sourceWorktreePath: z.string(),
  configurationPath: z.string().nullable(),
  /** Relative path of the checkout inside the host checkout. */
  mountPath: z.string(),
  host: z.object({
    gitCommonDir: z.string(),
    repositoryRoot: z.string(),
    name: z.string(),
  }),
  status,
  error: z.string().optional(),
})

export type EnvironmentState = z.infer<typeof stateSchema>
export type AttachedState = z.infer<typeof attachedSchema>

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

export type Unlock = () => Promise<void>

const repositoryLockTimeout = 60_000
const lockPollInterval = 100

/** What a lock file records about the command that holds it. */
function lockOwner() {
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString()
  const command = [
    'wt',
    ...process.argv.slice(2),
  ].join(' ')
  return `${process.pid} (started ${started}): ${command}`
}

/**
 * Creates the lock file at `path` atomically with the owner's details. A lock
 * file is never removed by another command, because its owner may still run.
 */
async function acquire(path: string, locked: string): Promise<Unlock> {
  const temporary = join(dirname(path), `${randomUUID()}.tmp`)
  await writeFile(temporary, `${lockOwner()}\n`, { mode: 0o600, flag: 'wx' })
  try {
    await link(temporary, path)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
      throw error
    const owner = await readFile(path, 'utf8').catch(() => '')
    throw new WtError('locked', `${locked} at ${path}${owner.trim()
      ? ` by PID ${owner.trim()}`
      : ''}. Retry when it exits. If the lock is stale, verify the owner has exited before removing the lock file.`)
  }
  finally {
    await unlink(temporary)
  }
  return async () => unlink(path)
}

class JsonStore<T extends { name: string }> {
  constructor(readonly directory: string, private readonly schema: z.ZodType<T>, private readonly kind: string) {}

  protected pathFor(name: string, suffix: string) {
    return join(this.directory, `${encodeURIComponent(name)}${suffix}`)
  }

  private async read(path: string) {
    const data = await readFile(path, 'utf8')
    try {
      return this.schema.parse(JSON.parse(data))
    }
    catch (error) {
      throw new Error(`Invalid ${this.kind} state in ${path}`, { cause: error })
    }
  }

  async save(state: T) {
    await mkdir(this.directory, { recursive: true })
    await writeAtomicFile(this.pathFor(state.name, '.json'), `${JSON.stringify(state, null, 2)}\n`)
  }

  /** Returns the state saved under `name`, or `undefined` when there is none. */
  async find(name: string): Promise<T | undefined> {
    const state = await this.read(this.pathFor(name, '.json')).catch((error: unknown) => {
      if (!isMissing(error))
        throw error
      return undefined
    })
    if (state !== undefined && state.name !== name)
      throw new WtError('not_found', `No managed worktree named ${name}. Did you mean ${state.name}?`)
    return state
  }

  async get(name: string): Promise<T> {
    const state = await this.find(name)
    if (state === undefined)
      throw new WtError('not_found', `No managed worktree named ${name}. Run wt ls to see the available worktrees.`)
    return state
  }

  async remove(name: string) {
    await unlink(this.pathFor(name, '.json'))
  }

  async list(): Promise<T[]> {
    const files = await readdir(this.directory).catch((error: unknown) => {
      if (isMissing(error))
        return []
      throw error
    })
    const states = await Promise.all(files.filter(file => file.endsWith('.json')).sort().map(async (file) => {
      const path = join(this.directory, file)
      try {
        const state = await this.read(path)
        if (this.pathFor(state.name, '.json') !== path)
          throw new Error('State name does not match its filename.')
        return state
      }
      catch (error) {
        if (!isMissing(error))
          process.stderr.write(`Skipping unreadable ${this.kind} state ${path}: ${(error as Error).message}\n`)
      }
    }))
    return states.filter(state => state !== undefined)
  }
}

export class StateStore extends JsonStore<EnvironmentState> {
  constructor(gitCommonDir: string) {
    super(join(gitCommonDir, 'wt'), stateSchema, 'worktree')
  }

  /**
   * Locks one worktree for as long as a command changes it. Fails at once when
   * another command holds the lock, because that command may run for minutes.
   * Names that differ only in case share a lock.
   */
  async lockWorktree(name: string): Promise<Unlock> {
    const directory = join(this.directory, 'locks')
    await mkdir(directory, { recursive: true })
    return acquire(join(directory, `${encodeURIComponent(name.toLowerCase())}.lock`), `Worktree ${name} is busy: it is locked`)
  }

  /**
   * Locks the repository's shared state for a short step: checking that a new
   * worktree's name and directory are free, registering it, and adding or
   * removing Git worktrees. Waits up to `timeout` milliseconds for another
   * command to finish its step.
   */
  async lockRepository(timeout = repositoryLockTimeout): Promise<Unlock> {
    await mkdir(this.directory, { recursive: true })
    const path = join(this.directory, 'repository.lock')
    const deadline = Date.now() + timeout
    for (;;) {
      try {
        return await acquire(path, 'Worktree operations are locked')
      }
      catch (error) {
        if ((error as WtError).code !== 'locked' || Date.now() >= deadline)
          throw error
      }
      await sleep(lockPollInterval)
      currentSignal()?.throwIfAborted()
    }
  }

  /** Runs `work` while the repository lock is held. */
  async withRepositoryLock<T>(work: () => Promise<T>): Promise<T> {
    const unlock = await this.lockRepository()
    try {
      return await work()
    }
    finally { await unlock() }
  }
}

/**
 * Worktrees of a repository that has no Docker environment of its own. Each
 * one is nested in an environment of its host repository. Their state lives
 * next to the environment state and uses the same repository lock.
 */
export class AttachedStore extends JsonStore<AttachedState> {
  constructor(gitCommonDir: string) {
    super(join(gitCommonDir, 'wt', 'attached'), attachedSchema, 'attached worktree')
  }
}
