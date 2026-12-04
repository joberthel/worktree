import type { Environment, Wt } from './cli.js'
import type { Repository } from './repositories.js'

/** What is known about one repository. */
export interface RepositoryState {
  repository: Repository
  /** The environments `wt ls` reported. Undefined until it has answered. */
  environments?: Environment[]
  /** Why the last `wt ls` failed. */
  error?: Error
}

type Listener = () => void

/**
 * The environments of each repository, as `wt ls` last reported them. A
 * refresh that is asked for while one runs is run once more afterwards, so
 * the last change is never missed.
 */
export class EnvironmentStore {
  private repositories: Repository[] = []
  private readonly states = new Map<string, RepositoryState>()
  private readonly running = new Map<string, Promise<void>>()
  private readonly queued = new Set<string>()
  private readonly listeners = new Set<Listener>()

  constructor(private readonly wt: Pick<Wt, 'list'>) {}

  onDidChange(listener: Listener) {
    this.listeners.add(listener)
    return {
      dispose: () => {
        this.listeners.delete(listener)
      },
    }
  }

  /** Replaces the repositories. Ones that stay keep what was loaded for them. */
  setRepositories(repositories: Repository[]) {
    this.repositories = repositories
    for (const commonDir of [
      ...this.states.keys(),
    ]) {
      if (!repositories.some(repository => repository.commonDir === commonDir))
        this.states.delete(commonDir)
    }
    this.emit()
  }

  list(): RepositoryState[] {
    return this.repositories.map(repository => this.states.get(repository.commonDir) ?? { repository })
  }

  /** Whether every repository has answered without an environment and without an error. */
  get empty() {
    return this.list().every(state => state.environments?.length === 0)
  }

  /** Runs `wt ls` for one repository, or for all of them. */
  async refresh(commonDir?: string) {
    const targets = this.repositories.filter(repository => commonDir === undefined || repository.commonDir === commonDir)
    await Promise.all(targets.map(async repository => this.refreshRepository(repository)))
  }

  private async refreshRepository(repository: Repository): Promise<void> {
    const running = this.running.get(repository.commonDir)
    if (running !== undefined) {
      this.queued.add(repository.commonDir)
      return running
    }
    const task = this.load(repository).finally(() => {
      this.running.delete(repository.commonDir)
      if (this.queued.delete(repository.commonDir))
        void this.refreshRepository(repository)
    })
    this.running.set(repository.commonDir, task)
    return task
  }

  private async load(repository: Repository) {
    const state: RepositoryState = await this.wt.list(repository.cwd).then(
      environments => ({ repository, environments }),
      (error: unknown) => ({ repository, error: error as Error }),
    )
    if (!this.repositories.includes(repository))
      return
    this.states.set(repository.commonDir, state)
    this.emit()
  }

  private emit() {
    for (const listener of [...this.listeners])
      listener()
  }
}
