import type { EnvironmentStateKind } from '../../src/environment-state.js'
import type { Environment } from './cli.js'
import { isAbsolute, relative, sep } from 'node:path'
import { environmentState } from '../../src/environment-state.js'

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

/** A line of the tooltip. */
export interface TooltipField {
  label: string
  value: string
  /** Shows the value as a link that opens it as a URL or reveals it as a folder. */
  opens?: 'url' | 'folder'
  /** Adds a button that copies the value. */
  copy?: boolean
}

/** How the tree shows an environment, independent of the VS Code API. */
export interface EnvironmentPresentation {
  label: string
  description: string
  /** What a screen reader says: the label, the state the icon shows, and the description. */
  accessibilityLabel: string
  icon: Icon
  contextValue: string
  tooltip: {
    title: string
    fields: TooltipField[]
  }
}

function hostOf(url: string) {
  return URL.canParse(url)
    ? new URL(url).host
    : url
}

/** Whether `path` is `directory` or inside it. */
export function contains(directory: string, path: string) {
  const relation = relative(directory, path)
  return relation === '' || (relation.split(sep)[0] !== '..' && !isAbsolute(relation))
}

/**
 * `current` is whether this window has the environment's worktree open. The
 * icon shows the state, and the tooltip names it. The description shows the
 * branch when it differs from the name, then either that this window has it
 * open or its URL.
 */
export function presentEnvironment(environment: Environment, current: boolean): EnvironmentPresentation {
  const state = environmentState(environment.status, environment.dockerStatus)
  const details: string[] = []
  if (environment.branch === null)
    details.push('detached')
  else if (environment.branch !== environment.name)
    details.push(environment.branch)
  if (current)
    details.push('this window')
  else if (environment.url !== null)
    details.push(hostOf(environment.url))
  const fields: TooltipField[] = [
    environment.branch === null
      ? { label: 'Branch', value: 'detached' }
      : { label: 'Branch', value: environment.branch, copy: true },
    { label: 'State', value: state.label },
  ]
  if (environment.path !== null) {
    fields.push({
      label: 'Path',
      value: environment.path,
      opens: 'folder',
      copy: true,
    })
  }
  if (environment.projectName !== null)
    fields.push({ label: 'Compose project', value: environment.projectName, copy: true })
  if (environment.url !== null) {
    fields.push({
      label: 'URL',
      value: environment.url,
      opens: 'url',
      copy: true,
    })
  }
  return {
    label: environment.name,
    description: details.join(' · '),
    accessibilityLabel: [environment.name, state.label, ...details].join(', '),
    icon: icons[state.kind],
    contextValue: `environment.${state.kind}`,
    tooltip: { title: environment.name, fields },
  }
}
