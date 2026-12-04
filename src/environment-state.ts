/*
 * The state of an environment as `wt ls` shows it. The VS Code extension
 * bundles this file, so both describe environments the same way.
 */

/** What a state means, independent of how a view draws it. */
export type EnvironmentStateKind
  = | 'running'
    | 'stopped'
    | 'finished'
    | 'missing'
    | 'busy'
    | 'failed'
    | 'unknown'

export interface EnvironmentState {
  /** The text of the STATE column, such as `running (1 exited)` or `creating`. */
  label: string
  kind: EnvironmentStateKind
}

const setupKinds: Partial<Record<string, EnvironmentStateKind>> = {
  creating: 'busy',
  resetting: 'busy',
  removing: 'busy',
  failed: 'failed',
}

const dockerKinds: Partial<Record<string, EnvironmentStateKind>> = {
  running: 'running',
  stopped: 'stopped',
  finished: 'finished',
  missing: 'missing',
}

/**
 * The setup status until the environment is ready, then the summary of its
 * containers. `running (N exited)` counts as running.
 */
export function environmentState(status: string | null | undefined, dockerStatus: string): EnvironmentState {
  if (status !== undefined && status !== null && status !== 'ready')
    return { label: status, kind: setupKinds[status] ?? 'unknown' }
  return { label: dockerStatus, kind: dockerKinds[dockerStatus.split(' ')[0]] ?? 'unknown' }
}
