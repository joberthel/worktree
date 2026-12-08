import type { Hook, WtConfig } from '../config/schema.js'
import type { ProcessOutputHandler } from './process.js'
import type { ProgressReporter } from './progress.js'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, resolve } from 'node:path'
import process from 'node:process'
import { runCompose, worktreeResourceName } from '../docker/compose.js'
import { gitEnvironment } from '../git/repository.js'
import { run } from './process.js'
import { hookLabel, outputReporter, runStep } from './progress.js'

export async function validateHook(hook: Hook, root: string, setting = 'Hook script') {
  if (typeof hook !== 'string')
    return
  try {
    const file = resolve(root, hook)
    if (!(await stat(file)).isFile())
      throw new Error('Expected an executable file.')
    await access(file, constants.X_OK)
  }
  catch (error) {
    throw new Error(`${setting}: ${hook} is missing or not executable in ${root}. Commit the executable script or include it in copy.`, { cause: error })
  }
}

export async function validateSourceHooks(hooks: WtConfig['hooks'], sourcePath: string) {
  for (const phase of ['before_create', 'after_create'] as const) {
    const hook = hooks.source?.[phase]
    if (hook !== undefined)
      await validateHook(hook, sourcePath, `hooks.source.${phase}`)
  }
}

export async function validateWorktreeHooks(hooks: WtConfig['hooks'], root: string, directoryForPath = (_path: string) => root) {
  for (const phase of ['before_create', 'after_create'] as const) {
    const hook = hooks.worktree?.[phase]
    if (typeof hook === 'string')
      await validateHook(hook, directoryForPath(hook), `hooks.worktree.${phase}`)
  }
}

/**
 * The hooks `wt reset` runs again. Source hooks prepare the source checkout,
 * such as updating it, and a reset rebuilds only the worktree's environment.
 */
export function resetHooks(hooks: WtConfig['hooks']): WtConfig['hooks'] {
  const { source: _source, ...worktree } = hooks
  return worktree
}

export async function runHook(hook: Hook, cwd: string, env: NodeJS.ProcessEnv, onOutput?: ProcessOutputHandler) {
  const command = typeof hook === 'string'
    ? resolve(cwd, hook)
    : '/bin/sh'
  const args = typeof hook === 'string'
    ? []
    : ['-c', hook.script]
  return run(command, args, cwd, { env, onOutput })
}

export interface HookEnvironment {
  name: string
  path: string
  projectName: string
  sourceWorktreePath: string
  sourceProject: string
  branch: string
  targetComposeFiles: string[]
  sourceComposeFiles: string[]
  overridePath: string
  /** Extra variables for this layer's hooks. */
  variables?: Record<string, string>
}

/**
 * Hooks of one configuration file with the environment they describe. A
 * scoped layer belongs to a checkout nested in the environment, such as a
 * plugin, and its labels carry the scope.
 */
export interface HookLayer {
  hooks: WtConfig['hooks']
  environment: HookEnvironment
  scope?: string
}

/**
 * Runs the hooks configured for one phase of creating or resetting an
 * environment. Source hooks wrap worktree hooks: they run first before
 * Compose startup and last after it. `COMPOSE_PROJECT_NAME` follows the
 * directory a hook runs in, so plain `docker compose` commands address the
 * Compose project that lives there.
 */
export async function runCreateHooks(phase: 'before_create' | 'after_create', hooks: WtConfig['hooks'], environment: HookEnvironment, progress?: ProgressReporter, scope?: string) {
  const separator = process.env.COMPOSE_PATH_SEPARATOR ?? delimiter
  const targetFiles = [...environment.targetComposeFiles, environment.overridePath].join(separator)
  const sourceFiles = environment.sourceComposeFiles.join(separator)
  const shared = {
    ...gitEnvironment(),
    WORKTREE_NAME: worktreeResourceName(environment.name),
    WORKTREE_ORIGINAL_NAME: environment.name,
    WORKTREE_BRANCH: environment.branch,
    WORKTREE_COMPOSE_FILE: targetFiles,
    SOURCE_COMPOSE_FILE: sourceFiles,
    WORKTREE_PATH: environment.path,
    WORKTREE_COMPOSE_PROJECT_NAME: environment.projectName,
    SOURCE_WORKTREE_PATH: environment.sourceWorktreePath,
    SOURCE_COMPOSE_PROJECT_NAME: environment.sourceProject,
    ...environment.variables,
  }
  const steps = [
    {
      name: `source.${phase}`,
      hook: hooks.source?.[phase],
      cwd: environment.sourceWorktreePath,
      project: environment.sourceProject,
      files: sourceFiles,
    },
    {
      name: `worktree.${phase}`,
      hook: hooks.worktree?.[phase],
      cwd: environment.path,
      project: environment.projectName,
      files: targetFiles,
    },
  ] as const
  for (const { name, hook, cwd, project, files } of phase === 'before_create'
    ? steps
    : [...steps].reverse()) {
    if (hook === undefined)
      continue
    const label = hookLabel(name, hook, scope)
    const env = { ...shared, COMPOSE_PROJECT_NAME: project, COMPOSE_FILE: files }
    await runStep(progress, label, async () => runHook(hook, cwd, env, outputReporter(progress, label)))
  }
}

/**
 * Runs the before hooks, starts the environment, and runs the after hooks.
 * Nested layers run after the environment's own hooks in both phases, so
 * their after hooks see a fully prepared environment.
 */
export async function startWithHooks(hooks: WtConfig['hooks'], environment: HookEnvironment, progress?: ProgressReporter, nested: HookLayer[] = []) {
  const layers: HookLayer[] = [
    { hooks, environment },
    ...nested,
  ]
  for (const layer of layers)
    await runCreateHooks('before_create', layer.hooks, layer.environment, progress, layer.scope)
  const label = 'Starting Docker Compose services'
  await runStep(progress, label, async () => runCompose(environment, environment.targetComposeFiles, ['up', '-d'], {
    onOutput: outputReporter(progress, label),
  }))
  for (const layer of layers)
    await runCreateHooks('after_create', layer.hooks, layer.environment, progress, layer.scope)
}
