import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'

interface StateFilesystem {
  mkdir: typeof mkdir
  open: typeof open
  readFile: typeof readFile
  unlink: typeof unlink
  writeFile: typeof writeFile
}

export interface EnvironmentState {
  schemaVersion: 1
  repositoryId: string
  name: string
  path: string
  branch: string
  sourceWorktreePath: string
  sourceProject: string
  composeFiles: string[]
  overridePath: string
  projectName: string
  volumes: Record<string, string>
  status: 'creating' | 'ready' | 'resetting' | 'failed'
  error?: string
}

export class StateStore {
  readonly directory: string
  private readonly filesystem: StateFilesystem

  constructor(gitCommonDir: string, filesystem: Partial<StateFilesystem> = {}) {
    this.directory = join(gitCommonDir, 'wt')
    this.filesystem = {
      mkdir,
      open,
      readFile,
      unlink,
      writeFile,
      ...filesystem,
    }
  }

  private pathFor(name: string, suffix: string) {
    return join(this.directory, `${encodeURIComponent(name)}${suffix}`)
  }

  async init() { await this.filesystem.mkdir(this.directory, { recursive: true }) }
  async save(state: EnvironmentState) {
    await this.init()
    await this.filesystem.writeFile(this.pathFor(state.name, '.json'), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
  }

  async get(name: string): Promise<EnvironmentState> {
    return JSON.parse(await this.filesystem.readFile(this.pathFor(name, '.json'), 'utf8')) as EnvironmentState
  }

  async remove(name: string) {
    await this.filesystem.unlink(this.pathFor(name, '.json'))
  }

  async list(): Promise<EnvironmentState[]> {
    await this.init()
    const { readdir } = await import('node:fs/promises')
    const files = (await readdir(this.directory)).filter(file => file.endsWith('.json'))
    return Promise.all(files.map(async file => this.filesystem.readFile(join(this.directory, file), 'utf8').then(data => JSON.parse(data) as EnvironmentState)))
  }

  async lock(name: string): Promise<() => Promise<void>> {
    await this.init()
    const path = this.pathFor(name, '.lock')
    for (;;) {
      try {
        const token = `${process.pid}:${randomUUID()}`
        const handle = await this.filesystem.open(path, 'wx', 0o600)
        await handle.writeFile(token)
        await handle.close()
        return async () => {
          const current = await this.filesystem.readFile(path, 'utf8').catch(() => '')
          if (current === token)
            await this.filesystem.unlink(path)
        }
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
          throw error
        const pid = Number((await this.filesystem.readFile(path, 'utf8').catch(() => '')).split(':')[0])
        if (!Number.isSafeInteger(pid) || pid < 1) {
          await this.filesystem.unlink(path).catch(() => undefined)
          continue
        }
        try {
          process.kill(pid, 0)
          throw new Error(`Environment ${name} is locked by process ${pid}`)
        }
        catch (probe) {
          if ((probe as NodeJS.ErrnoException).code !== 'ESRCH')
            throw probe
          await this.filesystem.unlink(path).catch(() => undefined)
        }
      }
    }
  }
}
