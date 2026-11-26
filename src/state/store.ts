import { randomUUID } from 'node:crypto'
import { link, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { z } from 'zod'
import { writeAtomicFile } from './atomic-file.js'

const stateSchema = z.object({
  schemaVersion: z.literal(1),
  repositoryId: z.string(),
  repositoryRoot: z.string().optional(),
  name: z.string(),
  path: z.string(),
  branch: z.string(),
  sourceWorktreePath: z.string(),
  sourceProject: z.string(),
  configurationPath: z.string().nullable().optional(),
  composeFiles: z.array(z.string()),
  overridePath: z.string(),
  projectName: z.string(),
  volumes: z.record(z.string(), z.string()),
  retiredVolumes: z.array(z.string()).optional(),
  status: z.enum([
    'creating',
    'ready',
    'resetting',
    'removing',
    'failed',
  ]),
  error: z.string().optional(),
})

export type EnvironmentState = z.infer<typeof stateSchema>

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

export class StateStore {
  readonly directory: string

  constructor(gitCommonDir: string) {
    this.directory = join(gitCommonDir, 'wt')
  }

  private pathFor(name: string, suffix: string) {
    return join(this.directory, `${encodeURIComponent(name)}${suffix}`)
  }

  private async read(path: string) {
    const data = await readFile(path, 'utf8')
    try {
      return stateSchema.parse(JSON.parse(data))
    }
    catch (error) {
      throw new Error(`Invalid worktree state in ${path}`, { cause: error })
    }
  }

  async save(state: EnvironmentState) {
    await mkdir(this.directory, { recursive: true })
    await writeAtomicFile(this.pathFor(state.name, '.json'), `${JSON.stringify(state, null, 2)}\n`)
  }

  async get(name: string): Promise<EnvironmentState> {
    const state = await this.read(this.pathFor(name, '.json')).catch((error: unknown) => {
      if (!isMissing(error))
        throw error
      throw new Error(`No managed worktree named ${name}. Run wt ls to see the available worktrees.`)
    })
    if (state.name !== name)
      throw new Error(`No managed worktree named ${name}. Did you mean ${state.name}?`)
    return state
  }

  async remove(name: string) {
    await unlink(this.pathFor(name, '.json'))
  }

  async list(): Promise<EnvironmentState[]> {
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
          process.stderr.write(`Skipping unreadable worktree state ${path}: ${(error as Error).message}\n`)
      }
    }))
    return states.filter(state => state !== undefined)
  }

  async lock(name: string): Promise<() => Promise<void>> {
    await mkdir(this.directory, { recursive: true })
    const path = this.pathFor(name, '.lock')
    const temporary = this.pathFor(randomUUID(), '.tmp')
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString()
    await writeFile(temporary, `${process.pid} (started ${started})\n`, { mode: 0o600, flag: 'wx' })
    try {
      await link(temporary, path)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
        throw error
      const owner = await readFile(path, 'utf8').catch(() => '')
      throw new Error(`Worktree operations are locked at ${path}${owner.trim()
        ? ` by PID ${owner.trim()}`
        : ''}. Retry when it exits. If the lock is stale, verify the owner has exited before removing the lock file.`)
    }
    finally {
      await unlink(temporary)
    }
    return async () => unlink(path)
  }
}
