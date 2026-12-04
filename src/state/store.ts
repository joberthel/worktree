import type { Unlock } from './lock-file.js'
import { mkdir, readdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { WtError } from '../errors.js'
import { currentSignal } from '../operations/process.js'
import { onStepStarted } from '../operations/progress.js'
import { writeAtomicFile } from './atomic-file.js'
import { acquireLock, inspectLock } from './lock-file.js'

export type { Unlock } from './lock-file.js'

const status = z.enum([
  'creating',
  'ready',
  'resetting',
  'removing',
  'failed',
])

/** The statuses of a create, reset or remove that runs or was interrupted. */
const busyStatuses = new Set<string>(['creating', 'resetting', 'removing'])

/** Fields that wt writes while a create, reset or remove runs; see {@link JsonStore.save}. */
const operationFields = {
  /** Label of the step of the operation that started last, or `null` before its first step. */
  step: z.string().nullable().optional(),
  /** When wt recorded the start of the operation, as an ISO 8601 time. */
  startedAt: z.string().optional(),
}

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
  ...operationFields,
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
  ...operationFields,
})

export type EnvironmentState = z.infer<typeof stateSchema>
export type AttachedState = z.infer<typeof attachedSchema>

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

const repositoryLockTimeout = 60_000
const lockPollInterval = 100

let pendingWrites: Promise<unknown> = Promise.resolve()

/**
 * Runs the changes of state files one after another, in the order they are
 * requested, so a step recorded in the background never lands after a later
 * status.
 */
async function queueWrite(write: () => Promise<unknown>) {
  const result = pendingWrites.then(write)
  pendingWrites = result.catch(() => undefined)
  await result
}

async function writeState(path: string, state: object) {
  const contents = `${JSON.stringify(state, null, 2)}\n`
  await queueWrite(async () => {
    await mkdir(dirname(path), { recursive: true })
    await writeAtomicFile(path, contents)
  })
}

interface RunningOperation {
  state: { status: string }
  startedAt: string
  step: string | null
}

/**
 * The operations this process saw start, by the path of their state file,
 * until any store saves another status there or removes the file.
 */
const runningOperations = new Map<string, RunningOperation>()
const stepRecorders = new Map<string, (step: string) => void>()

function withOperation({ state, step, startedAt }: RunningOperation) {
  return { ...state, step, startedAt }
}

/** The listener that saves the state at `path` again with each step that starts. */
function stepRecorder(path: string) {
  let recorder = stepRecorders.get(path)
  if (recorder === undefined) {
    recorder = (step: string) => {
      const operation = runningOperations.get(path)
      if (operation === undefined)
        return
      operation.step = step
      // The step only informs readers, so a failed write must not fail the operation.
      writeState(path, withOperation(operation)).catch(() => undefined)
    }
    stepRecorders.set(path, recorder)
  }
  return recorder
}

class JsonStore<T extends { name: string, status: string, step?: string | null, startedAt?: string }> {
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

  /**
   * Saves `state`. While its status is `creating`, `resetting` or `removing`,
   * the saved state also holds when the operation started and the label of
   * its current step, which is saved again each time a step of the current
   * operation starts. Other statuses drop both fields.
   */
  async save(state: T) {
    const { step: _step, startedAt: _startedAt, ...plain } = state
    const path = this.pathFor(state.name, '.json')
    if (!busyStatuses.has(state.status)) {
      runningOperations.delete(path)
      return writeState(path, plain)
    }
    const previous = runningOperations.get(path)
    const operation = previous?.state.status === state.status
      ? { ...previous, state: plain }
      : {
          state: plain,
          startedAt: new Date().toISOString(),
          step: null,
        }
    runningOperations.set(path, operation)
    onStepStarted(stepRecorder(path))
    return writeState(path, withOperation(operation))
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
    const path = this.pathFor(name, '.json')
    runningOperations.delete(path)
    await queueWrite(async () => unlink(path))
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

  private worktreeLockPath(name: string) {
    return join(this.directory, 'locks', `${encodeURIComponent(name.toLowerCase())}.lock`)
  }

  private get repositoryLockPath() {
    return join(this.directory, 'repository.lock')
  }

  /**
   * Locks one worktree for as long as a command changes it. Fails at once when
   * another command holds the lock, because that command may run for minutes.
   * Names that differ only in case share a lock.
   */
  async lockWorktree(name: string): Promise<Unlock> {
    const path = this.worktreeLockPath(name)
    await mkdir(dirname(path), { recursive: true })
    return acquireLock(path, {
      busy: `Worktree ${name} is busy: it is locked`,
      lock: `the lock of worktree ${name}`,
      unlock: `wt unlock ${name}`,
    })
  }

  /**
   * Locks the repository's shared state for a short step: checking that a new
   * worktree's name and directory are free, registering it, and adding or
   * removing Git worktrees. Waits up to `timeout` milliseconds for another
   * command to finish its step.
   */
  async lockRepository(timeout = repositoryLockTimeout): Promise<Unlock> {
    await mkdir(this.directory, { recursive: true })
    const deadline = Date.now() + timeout
    for (;;) {
      try {
        return await acquireLock(this.repositoryLockPath, {
          busy: 'Worktree operations are locked',
          lock: 'the repository lock',
          unlock: 'wt unlock --repository',
        })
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

  /** The lock of worktree `name` and its owner, or `undefined` when it is not locked. */
  async inspectWorktreeLock(name: string) {
    return inspectLock(this.worktreeLockPath(name))
  }

  /** The repository lock and its owner, or `undefined` when it is not locked. */
  async inspectRepositoryLock() {
    return inspectLock(this.repositoryLockPath)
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
