import type { EnvironmentState } from '../../src/environment-state.js'
import type { MainCheckout } from './cli.js'
import type { EnvironmentPresentation } from './environments.js'
import type { OperationRequest } from './operations.js'
import type { RepositoryState } from './store.js'
import type { Tooltip, TooltipLine } from './tooltip.js'
import type { MainNode } from './tree.js'
import { environmentState } from '../../src/environment-state.js'
import { containerLabels, containerSummary } from './details.js'
import { contains, stateIcon } from './environments.js'
import { field } from './tooltip.js'

/*
 * How the tree shows the main checkout of a repository, which wt does not
 * manage, and the `docker compose` commands that start, stop and restart its
 * Compose project. Independent of the VS Code API, like environments.ts.
 */

/**
 * The name the operations of this window use for the project of a main
 * checkout. It starts with `:`, which no worktree name can, so the operations
 * key it by the project directory alone: a nested repository and its host
 * share the project, so they share its busy state, and one operation at a
 * time runs on it.
 */
export function mainOperationName({ projectDirectory }: MainCheckout) {
  return `:main:${projectDirectory}`
}

/** What the main checkout is called in its tooltip and in what a screen reader says, which tell it from the environments. */
export const mainDescription = 'main checkout'

/** The label of the row: the branch, as the main checkout has no name of its own. */
export function mainLabel({ branch }: MainCheckout) {
  return branch ?? 'detached HEAD'
}

/** The state the main checkout is shown in: its containers, or while this window runs an operation on it, that operation. */
export function mainState(main: MainCheckout, activity?: string): EnvironmentState {
  return activity === undefined
    ? environmentState(null, main.dockerStatus)
    : { label: activity, kind: 'busy' }
}

/**
 * The row of the main checkout. Like an environment row, its icon shows the
 * state, and its description says only whether this window has it open. Its
 * context value is `main.<state kind>.path`, followed by
 * `.current` when this window has it open and `.operating` while this window
 * runs an operation on it, so the menus that fit a worktree with a path can
 * match both with `^(environment|main)\.`.
 */
export function presentMain(main: MainCheckout, current: boolean, activity?: string): EnvironmentPresentation {
  const state = mainState(main, activity)
  const label = mainLabel(main)
  const details = current
    ? ['this window']
    : []
  const flags: Array<[flag: string, applies: boolean]> = [
    ['current', current],
    ['operating', activity !== undefined],
  ]
  return {
    label,
    description: details.join(' · '),
    accessibilityLabel: [
      label,
      mainDescription,
      state.label,
      ...details,
    ].join(', '),
    icon: stateIcon(state.kind),
    contextValue: [
      'main',
      state.kind,
      'path',
      ...flags.filter(([, applies]) => applies).map(([flag]) => flag),
    ].join('.'),
  }
}

/** The line that says where volumes come from and what Start runs, with the command as code. */
function noteLine({ path, projectDirectory }: MainCheckout): TooltipLine {
  const where = projectDirectory === path
    ? ' here.'
    : ' in the project directory.'
  return {
    separator: '',
    values: [
      { text: 'New worktrees copy their volumes from this project. Start runs ' },
      { text: 'docker compose up -d', code: true },
      { text: where },
    ],
  }
}

/** The fields of the main checkout: state, why there is no project, path, project directory, and Compose project. */
function mainFields(main: MainCheckout, activity: string | undefined): TooltipLine[] {
  const { path, projectDirectory, projectName, error } = main
  const lines: TooltipLine[] = [
    field('State', mainState(main, activity).label),
  ]
  if (error !== null)
    lines.push(field('Error', error, { copy: true }))
  lines.push(field('Path', path, { opens: 'folder', copy: true }))
  if (projectDirectory !== path)
    lines.push(field('Project directory', projectDirectory, { opens: 'folder', copy: true }))
  if (projectName !== null)
    lines.push(field('Compose project', projectName, { copy: true }))
  else if (error === null)
    lines.push(field('Compose project', 'none yet'))
  return lines
}

/**
 * The tooltip of the row of the main checkout: its fields, a line per
 * container, and what the project is for. Without a project yet, it says so,
 * and Start creates it.
 */
export function mainTooltip(main: MainCheckout, activity?: string): Tooltip {
  const labels = containerLabels(main.containers, main.projectName)
  return {
    title: `${mainLabel(main)} · ${mainDescription}`,
    sections: [
      mainFields(main, activity),
      main.containers.map((container, index) => containerSummary(container, labels[index])),
      [
        noteLine(main),
      ],
    ],
  }
}

/** The arguments of `docker compose` that name the project, or none without one. They find its containers, for Stop, Restart, logs and shells. */
export function projectArguments({ projectName }: MainCheckout) {
  return projectName === null
    ? []
    : ['-p', projectName]
}

/**
 * The arguments of `docker compose` that pin the project, for the commands
 * that can create containers: its project directory, name, and the Compose
 * files it was created with, so that Compose uses that project and not a
 * second one. Without a project yet, none, so Compose finds the files in the
 * project directory it runs in.
 */
export function pinnedProjectArguments({ projectName, projectDirectory, configFiles }: MainCheckout) {
  return projectName === null
    ? []
    : [
        '--project-directory',
        projectDirectory,
        '-p',
        projectName,
        ...configFiles.flatMap(file => ['-f', file]),
      ]
}

/** The lifecycle commands of an environment and of the main checkout. */
export type LifecycleAction = 'start' | 'stop' | 'restart'

/** The words of the lifecycle commands of both rows: the progress title and the state meanwhile. */
export const lifecycleWords: Record<LifecycleAction, { title: string, activity: string }> = {
  start: { title: 'Starting', activity: 'starting' },
  stop: { title: 'Stopping', activity: 'stopping' },
  restart: { title: 'Restarting', activity: 'restarting' },
}

/**
 * The arguments of `docker` for an action on the project of the main
 * checkout, run in its project directory. Start pins the project, or without
 * a project yet, creates it with `docker compose up -d`. Stop and Restart
 * need a project.
 */
export function mainArguments(main: MainCheckout, action: 'start'): string[]
export function mainArguments(main: MainCheckout, action: LifecycleAction): string[] | undefined
export function mainArguments(main: MainCheckout, action: LifecycleAction): string[] | undefined {
  if (action === 'start') {
    return [
      'compose',
      ...pinnedProjectArguments(main),
      'up',
      '-d',
    ]
  }
  return main.projectName === null
    ? undefined
    : [
        'compose',
        ...projectArguments(main),
        action,
      ]
}

/** The commands of the lifecycle actions on the main checkout, as the progress names them. */
const mainCommands: Record<LifecycleAction, string> = {
  start: 'docker compose up -d',
  stop: 'docker compose stop',
  restart: 'docker compose restart',
}

/** The title of the progress of an action, such as "Starting shop: docker compose up -d". */
export function mainActionTitle(repositoryName: string, action: LifecycleAction) {
  return `${lifecycleWords[action].title} ${repositoryName}: ${mainCommands[action]}`
}

/**
 * The operation of an action on the project of the main checkout, run with
 * `docker` in its project directory, or undefined when Stop or Restart finds
 * no project. `title` replaces the title of the progress.
 */
export function mainRequest(node: MainNode, action: 'start', title?: string): OperationRequest
export function mainRequest(node: MainNode, action: LifecycleAction, title?: string): OperationRequest | undefined
export function mainRequest({ repository, main }: MainNode, action: LifecycleAction, title = mainActionTitle(repository.name, action)): OperationRequest | undefined {
  const args = mainArguments(main, action)
  return args === undefined
    ? undefined
    : {
        repository,
        name: mainOperationName(main),
        program: 'docker',
        args,
        cwd: main.projectDirectory,
        title,
        activity: lifecycleWords[action].activity,
      }
}

/**
 * The main checkout whose project `wt create` and the other commands that
 * copy volumes use when wt runs in `folder`: the one of the repository, when
 * the folder is inside it but not inside one of its worktrees, which can be
 * inside the main checkout too. Undefined when wt runs in a worktree, or
 * `wt info --main` has not answered or failed.
 */
export function mainCheckoutOf({ main, environments = [] }: RepositoryState, folder: string): MainCheckout | undefined {
  if (main === undefined || main instanceof Error || !contains(main.path, folder))
    return undefined
  return environments.some(({ path }) => path !== null && contains(path, folder))
    ? undefined
    : main
}
