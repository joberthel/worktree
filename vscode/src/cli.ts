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
  dockerStatus: string
  projectName: string | null
  url: string | null
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  }
  catch {
    return undefined
  }
}

/** The error object `wt` prints on stdout with `--format json`, if there is one. */
function reportedError(stdout = '') {
  const { error } = (parseJson(stdout) ?? {}) as { error?: { code?: unknown, message?: unknown } }
  return typeof error?.code === 'string' && typeof error.message === 'string'
    ? new WtError(error.code, error.message)
    : undefined
}

function toWtError(error: ExecFailure, executable: string) {
  if (error.code === 'ENOENT' || error.code === 'EACCES')
    return new WtNotFoundError(executable)
  const stderr = error.stderr?.trim() ?? ''
  return reportedError(error.stdout)
    ?? new WtError('error', stderr === ''
      ? error.message
      : stderr)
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
    const { stdout } = await this.exec(executable, [...args, '--format', 'json'], cwd)
      .catch((error: unknown) => {
        throw toWtError(error as ExecFailure, executable)
      })
    const result = parseJson(stdout)
    if (result === undefined)
      throw new WtError('error', `${executable} ${args.join(' ')} printed no JSON. Update wt.`)
    return result as T
  }

  async version(cwd: string) {
    const { version } = await this.json<{ version: string }>(['--version'], cwd)
    return version
  }

  async list(cwd: string) {
    return this.json<Environment[]>(['ls'], cwd)
  }
}
