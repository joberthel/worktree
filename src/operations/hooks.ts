import type { Hook, WtConfig } from '../config/schema.js'
import type { ProcessOutputHandler } from './process.js'
import type { ProgressReporter } from './progress.js'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'
import { worktreeResourceName } from '../docker/compose.js'
import { run } from './process.js'
import { hookLabel, outputReporter, runStep } from './progress.js'

export async function validateHook(hook: Hook, root: string) {
  if (typeof hook === 'string')
    await access(resolve(root, hook), constants.X_OK)
}

export async function validateSourceHooks(hooks: WtConfig['hooks'], sourcePath: string) {
  for (const hook of [hooks.source?.before_create, hooks.source?.after_create]) {
    if (hook !== undefined)
      await validateHook(hook, sourcePath)
  }
}

export async function runHook(hook: Hook, cwd: string, env: NodeJS.ProcessEnv, onOutput?: ProcessOutputHandler) {
  const command = typeof hook === 'string'
    ? resolve(cwd, hook)
    : '/bin/sh'
  const args = typeof hook === 'string'
    ? []
    : ['-c', hook.script]
  return onOutput === undefined
    ? run(command, args, cwd, env, true)
    : run(command, args, cwd, env, false, onOutput)
}

export interface HookEnvironment {
  name: string
  path: string
  projectName: string
  sourceWorktreePath: string
  sourceProject: string
}

/**
 * Runs the hooks configured for one phase of creating or resetting an
 * environment. Source hooks wrap worktree hooks: they run first before
 * Compose startup and last after it. `COMPOSE_PROJECT_NAME` follows the
 * directory a hook runs in, so plain `docker compose` commands address the
 * Compose project that lives there.
 */
export async function runCreateHooks(phase: 'before_create' | 'after_create', hooks: WtConfig['hooks'], environment: HookEnvironment, progress?: ProgressReporter) {
  const shared = {
    ...process.env,
    WORKTREE_NAME: worktreeResourceName(environment.name),
    WORKTREE_PATH: environment.path,
    WORKTREE_COMPOSE_PROJECT_NAME: environment.projectName,
    SOURCE_WORKTREE_PATH: environment.sourceWorktreePath,
    SOURCE_COMPOSE_PROJECT_NAME: environment.sourceProject,
  }
  const steps = [
    {
      name: `source.${phase}`,
      hook: hooks.source?.[phase],
      cwd: environment.sourceWorktreePath,
      project: environment.sourceProject,
    },
    {
      name: `worktree.${phase}`,
      hook: hooks.worktree?.[phase],
      cwd: environment.path,
      project: environment.projectName,
    },
  ] as const
  for (const { name, hook, cwd, project } of phase === 'before_create'
    ? steps
    : [...steps].reverse()) {
    if (hook === undefined)
      continue
    const label = hookLabel(name, hook)
    const env = { ...shared, COMPOSE_PROJECT_NAME: project }
    await runStep(progress, label, async () => runHook(hook, cwd, env, outputReporter(progress, label)))
  }
}
