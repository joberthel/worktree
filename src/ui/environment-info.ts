import type { ContainerInfo } from '../docker/containers.js'
import type { HostWorktree, NestedWorktree } from '../operations/manage.js'
import { portAddress } from '../docker/ports.js'
import { colorize } from './format-status.js'

type Variant = 'success' | 'warning' | 'error' | 'plain'

export interface EnvironmentInfo {
  name: string
  branch: string
  path: string
  status?: string
  /** Label of the current step of a running create, reset or remove. */
  step?: string | null
  /** When that operation started. */
  startedAt?: string
  projectName: string
  error?: string
  host?: HostWorktree
  nested?: NestedWorktree
  containers: ContainerInfo[]
  volumes: Record<string, string>
}

/** Icon and color of a container, from its Docker state and health. */
export function containerIndicator({ state, status }: ContainerInfo): { icon: string, variant: Variant } {
  if (state === 'running') {
    if (status.includes('(unhealthy)'))
      return { icon: '●', variant: 'error' }
    if (status.includes('(health: starting)'))
      return { icon: '●', variant: 'warning' }
    return { icon: '●', variant: 'success' }
  }
  if (state === 'restarting' || state === 'paused')
    return { icon: '●', variant: 'warning' }
  if (state === 'exited' && status.startsWith('Exited (0)'))
    return { icon: '○', variant: 'plain' }
  if (state === 'created')
    return { icon: '○', variant: 'warning' }
  return { icon: '○', variant: 'error' }
}

const statusVariants: Record<string, Variant> = {
  ready: 'success',
  failed: 'error',
}

/**
 * Display names of the containers: the Compose service, or the container
 * name for a service with several containers so the rows stay distinct.
 */
function displayNames(containers: ContainerInfo[]) {
  const counts = new Map<string, number>()
  for (const { service } of containers)
    counts.set(service, (counts.get(service) ?? 0) + 1)
  return containers.map(container => counts.get(container.service) === 1
    ? container.service
    : container.name)
}

function section(title: string, rows: string[]) {
  return rows.length
    ? [
        title,
        ...rows.map(row => `  ${row}`),
      ]
    : [`${title}  ${colorize('none', 'plain')}`]
}

/** Formats `wt info` as aligned fields, then the services and volumes. */
export function formatEnvironmentInfo(info: EnvironmentInfo) {
  const status = info.status ?? 'unknown'
  const fields: [string, string][] = [
    ['Worktree', info.name],
    ['Branch', info.branch || '(detached)'],
    [
      'Status',
      colorize(status, statusVariants[status] ?? 'warning'),
    ],
    ['Path', info.path],
    ...(info.host === undefined
      ? []
      : [
          ['Host', `${info.host.name} (${info.host.path})`] as [string, string],
        ]),
    ['Compose', info.projectName],
    ...(info.error === undefined
      ? []
      : [
          [
            'Error',
            colorize(info.error, 'error'),
          ] as [string, string],
        ]),
  ]
  const labelWidth = Math.max(...fields.map(([label]) => label.length))
  const names = displayNames(info.containers)
  const nameWidth = Math.max(0, ...names.map(name => name.length))
  const services = info.containers.map((container, index) => {
    const { icon, variant } = containerIndicator(container)
    return `${colorize(icon, variant)} ${names[index].padEnd(nameWidth)}  ${container.status}`
  })
  const addresses = info.containers.flatMap((container, index) => container.address === undefined
    ? []
    : [
        {
          name: names[index],
          values: container.address.urls.length
            ? container.address.urls
            : [container.address.hostname],
        },
      ])
  const addressWidth = Math.max(0, ...addresses.map(({ name }) => name.length))
  const domains = addresses.flatMap(({ name, values }) => values.map((value, index) => `${(index === 0
    ? name
    : '').padEnd(addressWidth)}  ${value}`))
  const published = info.containers.flatMap((container, index) => container.ports.map(port => ({ name: names[index], port })))
  const portWidth = Math.max(0, ...published.map(({ name }) => name.length))
  const ports = published.map(({ name, port }, index) => `${(index > 0 && published[index - 1].name === name
    ? ''
    : name).padEnd(portWidth)}  ${portAddress(port)} → ${port.containerPort}/${port.protocol}`)
  const volumes = Object.entries(info.volumes)
  const volumeWidth = Math.max(0, ...volumes.map(([logical]) => logical.length))
  return [
    ...fields.map(([label, value]) => `${label.padEnd(labelWidth)}  ${value}`),
    '',
    ...section('Services', services),
    '',
    ...(domains.length
      ? [
          ...section('Domains', domains),
          '',
        ]
      : []),
    ...(ports.length
      ? [
          ...section('Ports', ports),
          '',
        ]
      : []),
    ...section('Volumes', volumes.map(([logical, volume]) => `${logical.padEnd(volumeWidth)} → ${volume}`)),
  ].join('\n')
}
