import type { Container, PublishedPort } from './cli.js'
import type { Icon } from './environments.js'
import type { Tooltip, TooltipLine, TooltipValue } from './tooltip.js'
import { field } from './tooltip.js'

/*
 * How the tree shows what `wt info` reports about an environment: its
 * services, their URLs, its volumes, and why its setup failed. Independent of
 * the VS Code API, like environments.ts.
 */

/** How a container is doing, from its Docker state and the health in its status. */
type ContainerKind
  = | 'running'
    | 'starting'
    | 'unhealthy'
    | 'busy'
    | 'stopped'
    | 'crashed'
    | 'unknown'

const containerIcons: Record<ContainerKind, Icon> = {
  running: { id: 'circle-filled', color: 'testing.iconPassed' },
  starting: { id: 'circle-filled', color: 'list.warningForeground' },
  unhealthy: { id: 'circle-filled', color: 'list.errorForeground' },
  busy: { id: 'loading~spin', color: 'charts.blue' },
  stopped: { id: 'circle-outline', color: 'disabledForeground' },
  crashed: { id: 'circle-outline', color: 'list.errorForeground' },
  unknown: { id: 'question' },
}

/** Docker states other than `running` and `exited`. */
const otherKinds: Partial<Record<string, ContainerKind>> = {
  created: 'stopped',
  paused: 'stopped',
  restarting: 'busy',
  removing: 'busy',
  dead: 'crashed',
}

/**
 * A running container is healthy, starting or unhealthy, or simply running
 * without a health check. An exited container is stopped when it exited with
 * code 0 and crashed otherwise.
 */
function containerKind({ state, status }: Container): ContainerKind {
  if (state === 'running') {
    if (status.includes('(unhealthy)'))
      return 'unhealthy'
    return status.includes('(health: starting)')
      ? 'starting'
      : 'running'
  }
  if (state === 'exited') {
    return status.startsWith('Exited (0)')
      ? 'stopped'
      : 'crashed'
  }
  return otherKinds[state] ?? 'unknown'
}

/** A port mapping such as `localhost:55001 → 80`, with the protocol unless it is TCP. */
function portMapping(port: PublishedPort) {
  const protocol = port.protocol === 'tcp'
    ? ''
    : `/${port.protocol}`
  return `${port.address} → ${port.containerPort}${protocol}`
}

/** The value of a port in a tooltip: its mapping, with a button that copies where to reach it. */
function portValue(port: PublishedPort): TooltipValue {
  return {
    text: portMapping(port),
    copy: { name: 'Port', value: port.address },
  }
}

/**
 * The row label of each container: its Compose service, or for a service
 * with several containers, the container name without the project prefix,
 * such as `worker-2` or `app-run-3f2a1c9d8e7b`.
 */
export function containerLabels(containers: readonly Container[], projectName: string | null): string[] {
  const counts = new Map<string, number>()
  for (const { service } of containers)
    counts.set(service, (counts.get(service) ?? 0) + 1)
  const prefix = `${projectName}-`
  return containers.map(({ name, service }) => {
    if (counts.get(service) === 1)
      return service
    return projectName !== null && name.startsWith(prefix) && name.length > prefix.length
      ? name.slice(prefix.length)
      : name
  })
}

/** How the tree shows a container. */
export interface ServicePresentation {
  label: string
  /** The published ports, such as `localhost:55001`. The icon shows the state. */
  description: string
  /** What a screen reader says: the label, Docker's status text, and the ports. */
  accessibilityLabel: string
  icon: Icon
  /** `service.<Docker state>`, followed by `.url` when the container has URLs. */
  contextValue: string
  tooltip: Tooltip
}

export function presentContainer(container: Container, label: string): ServicePresentation {
  const description = [
    ...new Set(container.ports.map(port => port.address)),
  ].join(', ')
  const flags = container.urls.length > 0
    ? '.url'
    : ''
  const lines: TooltipLine[] = [
    field('Container', container.name, { copy: true }),
    field('Status', container.status),
    ...container.ports.map(port => ({
      label: 'Port',
      values: [
        portValue(port),
      ],
    })),
  ]
  if (container.hostname !== null)
    lines.push(field('Hostname', container.hostname, { copy: true }))
  for (const url of container.urls)
    lines.push(field('URL', url, { opens: 'url', copy: true }))
  return {
    label,
    description,
    accessibilityLabel: [label, container.status, description].filter(part => part !== '').join(', '),
    icon: containerIcons[containerKind(container)],
    contextValue: `service.${container.state}${flags}`,
    tooltip: {
      title: container.service,
      sections: [lines],
    },
  }
}

/** A line of the environment's tooltip: the container's icon, label, status, and ports. */
export function containerSummary(container: Container, label: string): TooltipLine {
  return {
    icon: containerIcons[containerKind(container)].id,
    label,
    values: [
      { text: container.status },
      ...container.ports.map(portValue),
    ],
  }
}

/** The tooltip of a URL row: the service it belongs to, and the URL as a link. */
export function urlTooltip(service: string, url: string): Tooltip {
  return {
    title: service,
    sections: [
      [
        field('URL', url, { opens: 'url', copy: true }),
      ],
    ],
  }
}

/** The tooltip of a volume row: the Docker volume that holds the environment's copy. */
export function volumeTooltip(name: string, volume: string): Tooltip {
  return {
    title: name,
    sections: [
      [
        field('Docker volume', volume, { copy: true }),
      ],
    ],
  }
}

/** The first line of a message, for a row label. */
export function firstLine(message: string) {
  return message.trim().split('\n')[0].trim()
}

/** A tooltip with the full text of a message and a button that copies it. */
export function messageTooltip(title: string, message: string): Tooltip {
  return {
    title,
    sections: [
      [
        {
          values: [
            {
              text: message,
              copy: { name: 'Message' },
            },
          ],
        },
      ],
    ],
  }
}
