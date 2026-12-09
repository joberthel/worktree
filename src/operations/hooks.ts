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

export type HookSide = 'source' | 'worktree'

/**
 * Runs one configured hook of creating or resetting an environment. A source
 * hook runs in the source checkout, a worktree hook in the new worktree.
 * `COMPOSE_PROJECT_NAME` follows the directory a hook runs in, so plain
 * `docker compose` commands address the Compose project that lives there.
 */
export async function runCreateHook(side: HookSide, phase: 'before_create' | 'after_create', layer: HookLayer, progress?: ProgressReporter) {
  const { hooks, environment, scope } = layer
  const hook = hooks[side]?.[phase]
  if (hook === undefined)
    return
  const separator = process.env.COMPOSE_PATH_SEPARATOR ?? delimiter
  const targetFiles = [...environment.targetComposeFiles, environment.overridePath].join(separator)
  const sourceFiles = environment.sourceComposeFiles.join(separator)
  const [cwd, project, files] = side === 'source'
    ? [environment.sourceWorktreePath, environment.sourceProject, sourceFiles]
    : [environment.path, environment.projectName, targetFiles]
  const env = {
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
    COMPOSE_PROJECT_NAME: project,
    COMPOSE_FILE: files,
  }
  const label = hookLabel(`${side}.${phase}`, hook, scope)
  await runStep(progress, label, async () => runHook(hook, cwd, env, outputReporter(progress, label)))
}

/**
 * Runs the worktree before hooks, starts the environment, and runs the after
 * hooks, the worktree hook before the source hook of each layer. Source
 * before hooks run earlier, before files are copied and volumes cloned; see
 * `createManagedEnvironment`. Nested layers run after the environment's own
 * hooks in both phases, so their after hooks see a fully prepared
 * environment.
 */
export async function startWithHooks(hooks: WtConfig['hooks'], environment: HookEnvironment, progress?: ProgressReporter, nested: HookLayer[] = []) {
  const layers: HookLayer[] = [
    { hooks, environment },
    ...nested,
  ]
  for (const layer of layers)
    await runCreateHook('worktree', 'before_create', layer, progress)
  const label = 'Starting Docker Compose services'
  await runStep(progress, label, async () => runCompose(environment, environment.targetComposeFiles, ['up', '-d'], {
    onOutput: outputReporter(progress, label),
  }))
  for (const layer of layers) {
    await runCreateHook('worktree', 'after_create', layer, progress)
    await runCreateHook('source', 'after_create', layer, progress)
  }
}
