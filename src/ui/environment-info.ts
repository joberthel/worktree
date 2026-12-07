import type { ContainerInfo } from '../docker/containers.js'
import type { MainCheckoutInfo } from '../operations/main-checkout.js'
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
  const volumes = Object.entries(info.volumes)
  const volumeWidth = Math.max(0, ...volumes.map(([logical]) => logical.length))
  return [
    ...alignFields(fields),
    '',
    ...containerSections(info.containers),
    ...section('Volumes', volumes.map(([logical, volume]) => `${logical.padEnd(volumeWidth)} → ${volume}`)),
  ].join('\n')
}

function alignFields(fields: [string, string][]) {
  const labelWidth = Math.max(...fields.map(([label]) => label.length))
  return fields.map(([label, value]) => `${label.padEnd(labelWidth)}  ${value}`)
}

/** The Services, Domains and Ports sections, each followed by an empty line. Domains and Ports only when there are any. */
function containerSections(containers: ContainerInfo[]) {
  const names = displayNames(containers)
  const nameWidth = Math.max(0, ...names.map(name => name.length))
  const services = containers.map((container, index) => {
    const { icon, variant } = containerIndicator(container)
    return `${colorize(icon, variant)} ${names[index].padEnd(nameWidth)}  ${container.status}`
  })
  const addresses = containers.flatMap((container, index) => container.address === undefined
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
  const published = containers.flatMap((container, index) => container.ports.map(port => ({ name: names[index], port })))
  const portWidth = Math.max(0, ...published.map(({ name }) => name.length))
  const ports = published.map(({ name, port }, index) => `${(index > 0 && published[index - 1].name === name
    ? ''
    : name).padEnd(portWidth)}  ${portAddress(port)} → ${port.containerPort}/${port.protocol}`)
  return [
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
  ]
}

/** Formats `wt info --main`: the main checkout, its Compose project, and the project's services. */
export function formatMainCheckout(info: MainCheckoutInfo) {
  const fields: [string, string][] = [
    ['Main checkout', info.path],
    ['Branch', info.branch ?? '(detached)'],
    ...(info.projectDirectory === info.path
      ? []
      : [
          ['Host', info.projectDirectory] as [string, string],
        ]),
    ['Compose', info.projectName ?? colorize('none', 'warning')],
    ...(info.error === undefined
      ? []
      : [
          [
            'Error',
            colorize(info.error, 'error'),
          ] as [string, string],
        ]),
  ]
  if (info.error !== undefined)
    return alignFields(fields).join('\n')
  if (info.projectName === undefined) {
    return [
      ...alignFields(fields),
      '',
      `No Compose project runs in ${info.projectDirectory} yet. Start it with docker compose up -d there.`,
    ].join('\n')
  }
  return [
    ...alignFields(fields),
    '',
    ...containerSections(info.containers),
  ].join('\n').trimEnd()
}
