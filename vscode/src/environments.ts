import type { EnvironmentState, EnvironmentStateKind } from '../../src/environment-state.js'
import type { Environment, EnvironmentInfo } from './cli.js'
import type { InfoResult } from './store.js'
import type { Tooltip, TooltipLine, TooltipValue } from './tooltip.js'
import { isAbsolute, relative, sep } from 'node:path'
import { environmentState } from '../../src/environment-state.js'
import { containerLabels, containerSummary, firstLine } from './details.js'
import { field } from './tooltip.js'

/** A codicon and the theme color it is drawn in. */
export interface Icon {
  id: string
  color?: string
}

const icons: Record<EnvironmentStateKind, Icon> = {
  running: { id: 'circle-filled', color: 'testing.iconPassed' },
  stopped: { id: 'circle-outline', color: 'disabledForeground' },
  finished: { id: 'pass', color: 'disabledForeground' },
  missing: { id: 'warning', color: 'list.warningForeground' },
  busy: { id: 'loading~spin', color: 'charts.blue' },
  failed: { id: 'error', color: 'list.errorForeground' },
  unknown: { id: 'question' },
}

/** The icon of a state, as rows and pickers show it. */
export function stateIcon(kind: EnvironmentStateKind): Icon {
  return icons[kind]
}

/** How the tree shows an environment, independent of the VS Code API. */
export interface EnvironmentPresentation {
  label: string
  description: string
  /** What a screen reader says: the label, the state the icon shows, and the description. */
  accessibilityLabel: string
  icon: Icon
  /**
   * `environment.<state kind>`, followed by the flags that apply, in this
   * order: `.path` when the worktree has a path, `.url` when the
   * environment has a URL, `.current` when this window has it open, and
   * `.operating` while this window runs an operation on it.
   * Menus match it with `viewItem =~ /…/`, and the Command Palette
   * matches the commands it fits through `wt.applicableCommands`.
   */
  contextValue: string
}

function hostOf(url: string) {
  return URL.canParse(url)
    ? new URL(url).host
    : url
}

/**
 * The state an environment is shown in. While this window runs an operation
 * on it, that is the operation, such as `stopping`, and the environment counts
 * as busy, so its actions wait until the operation has finished.
 */
export function shownState(environment: Environment, activity?: string): EnvironmentState {
  return activity === undefined
    ? environmentState(environment.status, environment.dockerStatus)
    : { label: activity, kind: 'busy' }
}

/** Whether `path` is `directory` or inside it. */
export function contains(directory: string, path: string) {
  const relation = relative(directory, path)
  return relation === '' || (relation.split(sep)[0] !== '..' && !isAbsolute(relation))
}

/**
 * Whether the environment has services, URLs and volumes to show. One that
 * is being created, reset or removed has none until wt has finished.
 */
export function showsDetails(environment: Environment) {
  return environmentState(environment.status, environment.dockerStatus).kind !== 'busy'
}

/**
 * `current` is whether this window has the environment's worktree open, and
 * `activity` what this window is doing to it, such as `stopping`. The icon
 * shows the state, and the tooltip names it. The description shows the
 * branch when it differs from the name, and that this window has it open.
 * It leaves out the URL, which the tooltip and the services show, so that
 * the row keeps its room for the name.
 */
export function presentEnvironment(environment: Environment, current: boolean, activity?: string): EnvironmentPresentation {
  const state = shownState(environment, activity)
  const details: string[] = []
  if (environment.branch === null)
    details.push('detached')
  else if (environment.branch !== environment.name)
    details.push(environment.branch)
  if (current)
    details.push('this window')
  const flags: Array<[flag: string, applies: boolean]> = [
    ['path', environment.path !== null],
    ['url', environment.url !== null],
    ['current', current],
    ['operating', activity !== undefined],
  ]
  return {
    label: environment.name,
    description: details.join(' · '),
    accessibilityLabel: [environment.name, state.label, ...details].join(', '),
    icon: icons[state.kind],
    contextValue: [
      'environment',
      state.kind,
      ...flags.filter(([, applies]) => applies).map(([flag]) => flag),
    ].join('.'),
  }
}

/** How the status bar shows the environment this window has open. */
export interface StatusPresentation {
  /** The icon of the state and the name, followed by the host of the URL when they fit together. */
  text: string
  /** What a screen reader says: the name, the state, and the host of the URL. */
  accessibilityLabel: string
}

/** The longest status bar text, without the icon, that still has room for the host of the URL. */
export const statusTextLimit = 50

/** Shows `$(…)` in a label as text, so a name or host cannot add an icon. */
export function escapeIcons(text: string) {
  return text.replaceAll('$(', '\\$(')
}

/**
 * The status bar item of the environment this window has open. Like a row,
 * it leaves the state to the icon. The host of the URL follows the name
 * unless that makes the item longer than `statusTextLimit`.
 */
export function presentStatus(environment: Environment, activity?: string): StatusPresentation {
  const state = shownState(environment, activity)
  const host = environment.url === null
    ? undefined
    : hostOf(environment.url)
  const label = host !== undefined && `${environment.name} · ${host}`.length <= statusTextLimit
    ? `${environment.name} · ${host}`
    : environment.name
  return {
    text: `$(${icons[state.kind].id}) ${escapeIcons(label)}`,
    accessibilityLabel: [environment.name, state.label, host].filter(part => part !== undefined).join(', '),
  }
}

/** The volumes line: the names from the Compose file, each with a button that copies its Docker volume. */
function volumesLine(volumes: EnvironmentInfo['volumes']): TooltipLine[] {
  const values = Object.entries(volumes).map(([name, volume]): TooltipValue => ({
    text: name,
    copy: { name: 'Docker volume', value: volume },
  }))
  return values.length === 0
    ? []
    : [
        { label: 'Volumes', values },
      ]
}

/** The host worktree of an environment that runs inside another checkout, with a link to its folder. */
function hostLine({ name, path }: NonNullable<EnvironmentInfo['host']>): TooltipLine {
  const values: TooltipValue[] = [
    { text: name },
  ]
  if (path !== null) {
    values.push({
      text: path,
      opens: 'folder',
      copy: { name: 'Host path' },
    })
  }
  return { label: 'Host', values }
}

/** The fields of `wt ls`, with what `wt info` adds: the error after the state, the host after the path, and the volumes. */
function fieldLines(environment: Environment, info: EnvironmentInfo | undefined, activity: string | undefined): TooltipLine[] {
  const { branch, path, projectName, url } = environment
  const lines: TooltipLine[] = [
    branch === null
      ? field('Branch', 'detached')
      : field('Branch', branch, { copy: true }),
    field('State', shownState(environment, activity).label),
  ]
  if (info?.error != null) {
    // The error can be the whole output of a failed command. Its row below the environment shows all of it.
    lines.push({
      label: 'Error',
      values: [
        {
          text: firstLine(info.error),
          copy: { name: 'Error', value: info.error },
        },
      ],
    })
  }
  if (path !== null)
    lines.push(field('Path', path, { opens: 'folder', copy: true }))
  if (info?.host != null)
    lines.push(hostLine(info.host))
  if (projectName !== null)
    lines.push(field('Compose project', projectName, { copy: true }))
  if (url !== null)
    lines.push(field('URL', url, { opens: 'url', copy: true }))
  if (info !== undefined)
    lines.push(...volumesLine(info.volumes))
  return lines
}

/**
 * The tooltip of an environment row and of the status bar item. `wt ls` gives
 * branch, state, path, Compose project and URL. `info`, from `wt info`, adds
 * the error of a failed setup, the host, the volumes, and one line per
 * service; when `wt info` failed, its message takes the place of the
 * services. While this window runs an operation on the environment, the
 * state is that `activity`, such as `stopping`.
 */
export function environmentTooltip(environment: Environment, info?: InfoResult, activity?: string): Tooltip {
  if (info instanceof Error) {
    return {
      title: environment.name,
      sections: [
        fieldLines(environment, undefined, activity),
        [
          {
            icon: 'warning',
            ...field('Services', info.message),
          },
        ],
      ],
    }
  }
  const containers = info?.containers ?? []
  const labels = containerLabels(containers, info?.projectName ?? null)
  return {
    title: environment.name,
    sections: [
      fieldLines(environment, info, activity),
      containers.map((container, index) => containerSummary(container, labels[index])),
    ],
  }
}
