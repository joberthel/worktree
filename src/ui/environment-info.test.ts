import type { ContainerInfo } from '../operations/manage.js'
import { describe, expect, it } from 'vitest'
import { containerIndicator, formatEnvironmentInfo } from './environment-info.js'

function container(service: string, state: string, status: string, name = `p-${service}-1`): ContainerInfo {
  return { name, service, state, status }
}

describe('formatEnvironmentInfo', () => {
  it('aligns the fields, services and volumes', () => {
    expect(formatEnvironmentInfo({
      name: 'feat/grid',
      branch: 'feat/grid',
      status: 'ready',
      path: '/worktrees/feat--grid',
      projectName: 'wt-shop-feat--grid',
      containers: [
        container('database', 'running', 'Up About an hour (healthy)'),
        container('web', 'running', 'Up About an hour'),
      ],
      volumes: { 'db-data': 'wt-shop-feat--grid-db-data', 'cache': 'wt-shop-feat--grid-cache' },
    })).toBe([
      'Worktree  feat/grid',
      'Branch    feat/grid',
      'Status    ready',
      'Path      /worktrees/feat--grid',
      'Compose   wt-shop-feat--grid',
      '',
      'Services',
      '  ● database  Up About an hour (healthy)',
      '  ● web       Up About an hour',
      '',
      'Volumes',
      '  db-data → wt-shop-feat--grid-db-data',
      '  cache   → wt-shop-feat--grid-cache',
    ].join('\n'))
  })

  it('shows the host, the error, a detached branch and empty sections', () => {
    expect(formatEnvironmentInfo({
      name: 'plugin',
      branch: '',
      status: 'failed',
      path: '/plugin',
      host: { name: 'main', path: '/main' },
      projectName: '-',
      error: 'copy failed',
      containers: [],
      volumes: {},
    })).toBe([
      'Worktree  plugin',
      'Branch    (detached)',
      'Status    failed',
      'Path      /plugin',
      'Host      main (/main)',
      'Compose   -',
      'Error     copy failed',
      '',
      'Services  none',
      '',
      'Volumes  none',
    ].join('\n'))
  })

  it('names each container of a scaled service', () => {
    const output = formatEnvironmentInfo({
      name: 'x',
      branch: 'x',
      status: 'ready',
      path: '/x',
      projectName: 'p',
      containers: [
        container('worker', 'running', 'Up 1 minute', 'p-worker-1'),
        container('worker', 'running', 'Up 1 minute', 'p-worker-2'),
      ],
      volumes: {},
    })
    expect(output).toContain('  ● p-worker-1  Up 1 minute')
    expect(output).toContain('  ● p-worker-2  Up 1 minute')
  })
})

describe('containerIndicator', () => {
  it.each([
    [
      'running',
      'Up 1 minute',
      '●',
      'success',
    ],
    [
      'running',
      'Up 1 minute (healthy)',
      '●',
      'success',
    ],
    [
      'running',
      'Up 5 seconds (health: starting)',
      '●',
      'warning',
    ],
    [
      'running',
      'Up 1 minute (unhealthy)',
      '●',
      'error',
    ],
    [
      'restarting',
      'Restarting (1) 2 seconds ago',
      '●',
      'warning',
    ],
    [
      'exited',
      'Exited (0) 1 minute ago',
      '○',
      'plain',
    ],
    [
      'exited',
      'Exited (137) 1 minute ago',
      '○',
      'error',
    ],
    ['created', 'Created', '○', 'warning'],
    ['dead', 'Dead', '○', 'error'],
  ])('shows %s with status %s as %s %s', (state, status, icon, variant) => {
    expect(containerIndicator(container('app', state, status))).toEqual({ icon, variant })
  })
})
