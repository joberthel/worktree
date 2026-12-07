import type { Environment, EnvironmentInfo, MainCheckout, Wt } from './cli.js'
import type { Repository } from './repositories.js'

/** What is known about one repository. */
export interface RepositoryState {
  repository: Repository
  /** The environments `wt ls` reported. Undefined until it has answered. */
  environments?: Environment[]
  /** Why the last `wt ls` failed. */
  error?: Error
  /** What `wt info --main` reported with the last `wt ls`, or why it failed. Undefined until it has answered. */
  main?: MainResult
}

/** What `wt info --main` reported about the main checkout, or why it failed. */
export type MainResult = MainCheckout | Error

/** What `wt info` reported for an environment, or why it failed. */
export type InfoResult = EnvironmentInfo | Error

type Listener = () => void

/**
 * The environments of each repository, as `wt ls` last reported them, and the
 * details `wt info` reported for some of them. A refresh that is asked for
 * while one runs is run once more afterwards, so the last change is never
 * missed, and it resolves once that run has answered.
 */
export class EnvironmentStore {
  private repositories: Repository[] = []
  private readonly states = new Map<string, RepositoryState>()
  private readonly running = new Map<string, Promise<void>>()
  /** The run of `wt ls` that follows the running one, by repository. */
  private readonly queued = new Map<string, Promise<void>>()
  private readonly listeners = new Set<Listener>()
  /** `wt info` by repository and environment name, kept until a refresh forgets it. */
  private readonly details = new Map<string, Map<string, Promise<InfoResult>>>()

  constructor(private readonly wt: Pick<Wt, 'list' | 'info' | 'main'>) {}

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
    const known = (commonDir: string) => repositories.some(repository => repository.commonDir === commonDir)
    for (const commonDir of [
      ...this.states.keys(),
    ]) {
      if (!known(commonDir))
        this.states.delete(commonDir)
    }
    for (const commonDir of [
      ...this.details.keys(),
    ]) {
      if (!known(commonDir))
        this.details.delete(commonDir)
    }
    this.emit()
  }

  list(): RepositoryState[] {
    return this.repositories.map(repository => this.states.get(repository.commonDir) ?? { repository })
  }

  /**
   * What `wt info` reports for an environment. It runs once, and its result is
   * kept until a refresh of the environment or its repository. For a
   * repository that has left the workspace, it is not kept.
   */
  async info(repository: Repository, name: string): Promise<InfoResult> {
    const kept = this.details.get(repository.commonDir)?.get(name)
    if (kept !== undefined)
      return kept
    const result = this.wt.info(name, repository.cwd).catch((error: unknown) => error as Error)
    if (this.repositories.includes(repository)) {
      const details = this.details.get(repository.commonDir) ?? new Map<string, Promise<InfoResult>>()
      this.details.set(repository.commonDir, details.set(name, result))
    }
    return result
  }

  /** Runs `wt ls` and `wt info --main` for one repository, or for all of them, and forgets what `wt info` reported for them. */
  async refresh(commonDir?: string) {
    const targets = this.repositories.filter(repository => commonDir === undefined || repository.commonDir === commonDir)
    for (const repository of targets)
      this.details.delete(repository.commonDir)
    await Promise.all(targets.map(async repository => this.refreshRepository(repository)))
  }

  /**
   * Runs `wt ls` and `wt info --main` for a repository and forgets what
   * `wt info` reported for the given environments only, for example after
   * their containers changed. With none, it keeps all of it, for example
   * after the containers of the main checkout changed.
   */
  async refreshEnvironments(commonDir: string, names: Iterable<string>) {
    const details = this.details.get(commonDir)
    for (const name of names)
      details?.delete(name)
    const repository = this.repositories.find(candidate => candidate.commonDir === commonDir)
    if (repository !== undefined)
      await this.refreshRepository(repository)
  }

  /**
   * Runs `wt ls` for a repository. While it runs, every further refresh waits
   * for one more run, which starts when the running one has ended, even if it
   * failed. So when a refresh resolves, the list shows the state from after it
   * was asked for. The next run takes the repository as the workspace has it
   * then, because reloading the workspace replaces the repository objects, and
   * it is left out when the repository has left the workspace.
   */
  private async refreshRepository(repository: Repository): Promise<void> {
    const { commonDir } = repository
    const queued = this.queued.get(commonDir)
    if (queued !== undefined)
      return queued
    const running = this.running.get(commonDir)
    if (running !== undefined) {
      const next = running.catch(() => {}).then(async () => {
        this.queued.delete(commonDir)
        const current = this.repositories.find(candidate => candidate.commonDir === commonDir)
        if (current !== undefined)
          await this.refreshRepository(current)
      })
      this.queued.set(commonDir, next)
      return next
    }
    const task = this.load(repository).finally(() => this.running.delete(commonDir))
    this.running.set(commonDir, task)
    return task
  }

  /** Runs `wt ls` and `wt info --main` together, so the view shows the environments and the main checkout at once. */
  private async load(repository: Repository) {
    const [listed, main] = await Promise.all([
      this.wt.list(repository.cwd).then(
        environments => ({ environments }),
        (error: unknown) => ({ error: error as Error }),
      ),
      this.wt.main(repository.cwd).catch((error: unknown) => error as Error),
    ])
    const state: RepositoryState = { repository, ...listed, main }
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
