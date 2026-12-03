/*
 * Errors with a stable code. `--format json` prints the code, so scripts and
 * coding agents can react to a failure without matching its message. The
 * codes are part of the public interface; messages may change in any release.
 */

export const errorCodes = [
  /** The command line is invalid. Exits with status 2. */
  'usage',
  /** The worktree name given to `wt create` is not allowed. */
  'invalid_name',
  /** No managed worktree has the given name. */
  'not_found',
  /** No name was given and the current directory is not inside a managed worktree. */
  'not_in_worktree',
  /** The worktree, its directory or its Compose project exists already. */
  'already_exists',
  /** `wt create` would create a branch that exists already; pass `--branch`. */
  'branch_exists',
  /** The branch given to `--branch` exists neither locally nor on a remote. */
  'branch_not_found',
  /** The branch given to `--branch` exists on several remotes. */
  'branch_ambiguous',
  /** The worktree is not ready; run `wt reset` or `wt rm`. */
  'not_ready',
  /** `wt create` made the worktree but its setup failed; run `wt reset` or `wt rm`. */
  'setup_failed',
  /** `wt rm`, `wt reset` or `wt unlock` needs `--force` without a terminal. */
  'confirmation_required',
  /** The current directory is inside the worktree that would be removed. */
  'inside_worktree',
  /** Another wt command holds the lock of the worktree, its source, or the repository. */
  'locked',
  /** `wt unlock` found no lock to remove. */
  'not_locked',
  /** The worktree or its lock changed while the command waited; retry it. */
  'changed',
  /** No single running Compose project belongs to the source checkout. */
  'no_compose_project',
  /** `.wt.yml` is missing, not valid YAML, or has invalid settings. */
  'invalid_config',
  /** The directory is not inside a Git checkout. */
  'not_a_repository',
  /** Git or Docker exited with an error. */
  'command_failed',
  /** The command was interrupted by SIGINT or SIGTERM. */
  'interrupted',
  /** Any other failure. */
  'error',
] as const

export type ErrorCode = typeof errorCodes[number]

export class WtError extends Error {
  constructor(readonly code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
  }
}

export class UsageError extends WtError {
  constructor(message: string) {
    super('usage', message)
  }
}

export function errorCode(error: unknown): ErrorCode {
  if (error instanceof WtError)
    return error.code
  if ((error as NodeJS.ErrnoException | undefined)?.code?.startsWith('ERR_PARSE_ARGS'))
    return 'usage'
  return 'error'
}
