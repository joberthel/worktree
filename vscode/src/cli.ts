import { execFile } from 'node:child_process'
import process from 'node:process'

/** Runs a program in `cwd` and resolves with its output, or rejects like `child_process.execFile`. */
export type Exec = (file: string, args: readonly string[], cwd: string) => Promise<{ stdout: string, stderr: string }>

/** The error `child_process.execFile` rejects with, carrying the program's output. */
interface ExecFailure extends Error {
  code?: string | number | null
  stdout?: string
  stderr?: string
}

export const execProgram: Exec = async (file, args, cwd) => new Promise((resolve, reject) => {
  execFile(file, [...args], {
    cwd,
    env: { ...process.env, NO_COLOR: '1' },
    maxBuffer: 16 * 1024 * 1024,
  }, (error, stdout, stderr) => {
    if (error)
      reject(Object.assign(error, { stdout, stderr }))
    else
      resolve({ stdout, stderr })
  })
})

/** `wt` ran and failed. `code` is the stable error code of its JSON output, or `error`. */
export class WtError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'WtError'
  }
}

/** The `wt` executable could not be started. */
export class WtNotFoundError extends Error {
  constructor(readonly executable: string) {
    super(`Could not run ${executable}. Install wt or set the wt.path setting.`)
    this.name = 'WtNotFoundError'
  }
}

/** One environment of `wt ls --format json`. */
export interface Environment {
  name: string
  branch: string | null
  path: string | null
  status: string | null
  /** The step that started last while a create, reset or remove runs, or null. Older versions of wt leave it out. */
  step?: string | null
  /** When the running create, reset or remove started, as an ISO time in UTC, or null. Older versions of wt leave it out. */
  startedAt?: string | null
  dockerStatus: string
  projectName: string | null
  url: string | null
  /** For a worktree of a nested repository, its host environment. Otherwise null. */
  host?: HostLink | null
  /** For a host environment, the worktree of a nested repository that it runs. Otherwise null. */
  nested?: NestedLink | null
}

/** The host environment of a worktree of a nested repository, as `wt ls` and `wt info` report it. */
export interface HostLink {
  /** The environment name in the host repository. */
  name: string
  /** The host worktree, or null when its environment is missing. */
  path: string | null
  /** The host repository's main checkout, where wt runs for the host environment. */
  repository: string
  /** The host repository's shared Git directory, with symbolic links resolved. */
  gitCommonDir: string
}

/** The worktree of a nested repository that a host environment runs, as `wt ls` and `wt info` report it. */
export interface NestedLink {
  /** The checkout of the nested repository that `wt create` ran in, where `wt rm` and `wt reset` of the worktree run. */
  repository: string
  /** The nested repository's shared Git directory, with symbolic links resolved. */
  gitCommonDir: string
  /** The worktree name in the nested repository. */
  name: string
  /** The nested checkout inside the host worktree. */
  path: string
}

/** A container port that is published on the host, as `wt info --format json` reports it. */
export interface PublishedPort {
  hostIp: string
  hostPort: number
  containerPort: number
  /** `tcp`, `udp` or `sctp`. */
  protocol: string
  /** Where to reach the port from the host, such as `localhost:55001`. */
  address: string
}

/** A container of an environment's Compose project, as `wt info --format json` reports it. */
export interface Container {
  name: string
  /** The Compose service. */
  service: string
  /**
   * The number of the container within its service, which
   * `docker compose exec --index` and `logs --index` take, or null for a
   * one-off container. Older versions of wt leave it out.
   */
  number?: number | null
  /** Whether `docker compose run` created the container. Older versions of wt leave it out. */
  oneOff?: boolean
  /** The Docker state, such as `running`, `exited` or `restarting`. */
  state: string
  /** Docker's status text, such as `Up 2 hours (healthy)` or `Exited (0) 2 days ago`. */
  status: string
  /** OrbStack's domain of the container, or null without OrbStack. */
  hostname: string | null
  /** URLs of the container's custom OrbStack domains. */
  urls: string[]
  ports: PublishedPort[]
}

/** One environment of `wt info --format json`. */
export interface EnvironmentInfo {
  name: string
  branch: string | null
  path: string
  status: string | null
  projectName: string | null
  /** Why the last create or reset failed. */
  error: string | null
  containers: Container[]
  /** The cloned volumes, from the volume name in the Compose file to the Docker volume. */
  volumes: Record<string, string>
}

/** The main checkout of a repository and its Compose project, as `wt info --main --format json` reports them. */
export interface MainCheckout {
  /** The main checkout, which wt does not manage. */
  path: string
  /** Its checked-out branch, or null when it is detached. */
  branch: string | null
  /** Where the Compose project runs: the main checkout, or for a nested repository the host checkout. */
  projectDirectory: string
  /** The Compose project, or null when it has no containers yet or several projects have. */
  projectName: string | null
  /** The Compose files the project was created with, which `docker compose up` needs to start the same project. */
  configFiles: string[]
  /** A summary of its containers, as in `wt ls`: `missing` without a project, `unknown` with several. */
  dockerStatus: string
  /** Why no project could be picked, such as when several projects have containers in the directory. */
  error: string | null
  containers: Container[]
}

/** The value of a JSON text, or undefined when it is not JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  }
  catch {
    return undefined
  }
}

/** The error object `wt` prints on stdout with `--format json`, if there is one. */
export function reportedError(stdout = '') {
  const { error } = (parseJson(stdout) ?? {}) as { error?: { code?: unknown, message?: unknown } }
  return typeof error?.code === 'string' && typeof error.message === 'string'
    ? new WtError(error.code, error.message)
    : undefined
}

/** wt prints its error on stderr after this mark. */
const errorMark = '✗ '

/** What wt printed on stderr, without the mark that it puts before an error. */
function stderrMessage(stderr: string) {
  return stderr.startsWith(errorMark)
    ? stderr.slice(errorMark.length)
    : stderr
}

function toWtError(error: ExecFailure, executable: string) {
  if (error.code === 'ENOENT' || error.code === 'EACCES')
    return new WtNotFoundError(executable)
  const stderr = error.stderr?.trim() ?? ''
  return reportedError(error.stdout)
    ?? new WtError('error', stderr === ''
      ? error.message
      : stderrMessage(stderr))
}

/** Runs the `wt` command line tool with JSON output. */
export class Wt {
  constructor(
    private readonly executable: () => string,
    private readonly exec: Exec = execProgram,
  ) {}

  /** Runs `wt <args> --format json` in `cwd` and parses what it prints. */
  async json<T>(args: readonly string[], cwd: string): Promise<T> {
    const executable = this.executable()
    const stdout = await this.run(executable, [...args, '--format', 'json'], cwd)
    const result = parseJson(stdout)
    if (result === undefined)
      throw new WtError('error', `${executable} ${args.join(' ')} printed no JSON. Update wt.`)
    return result as T
  }

  /**
   * Runs `wt <args> --format text` in `cwd` and returns what it prints for
   * people, without colors. The format is explicit, so that `WT_FORMAT=json`
   * in the environment does not change it.
   */
  async text(args: readonly string[], cwd: string): Promise<string> {
    return this.run(this.executable(), [...args, '--format', 'text'], cwd)
  }

  async version(cwd: string) {
    const { version } = await this.json<{ version: string }>(['--version'], cwd)
    return version
  }

  async list(cwd: string) {
    return this.json<Environment[]>(['ls'], cwd)
  }

  /** Runs `wt info` for an environment. wt only accepts names that do not start with `-`. */
  async info(name: string, cwd: string) {
    return this.json<EnvironmentInfo>(['info', name], cwd)
  }

  /** Runs `wt info --main`, which reports the main checkout of the repository of `cwd`. */
  async main(cwd: string) {
    return this.json<MainCheckout>(['info', '--main'], cwd)
  }

  /** Runs wt and resolves with its stdout, or rejects with the error it reported. */
  private async run(executable: string, args: readonly string[], cwd: string) {
    const { stdout } = await this.exec(executable, args, cwd)
      .catch((error: unknown) => {
        throw toWtError(error as ExecFailure, executable)
      })
    return stdout
  }
}
