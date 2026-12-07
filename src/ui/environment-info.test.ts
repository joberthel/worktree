import type { ContainerInfo } from '../docker/containers.js'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { containerIndicator, formatEnvironmentInfo, formatMainCheckout } from './environment-info.js'

function container(service: string, state: string, status: string, name = `p-${service}-1`): ContainerInfo {
  return {
    name,
    service,
    oneOff: false,
    state,
    status,
    domains: [],
    ports: [],
  }
}

function withTTY(run: () => void) {
  const descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true })
  try {
    run()
  }
  finally {
    if (descriptor)
      Object.defineProperty(process.stdout, 'isTTY', descriptor)
    else
      Reflect.deleteProperty(process.stdout, 'isTTY')
  }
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
      host: {
        name: 'main',
        path: '/main',
        repository: '/main-checkout',
        gitCommonDir: '/main-checkout/.git',
      },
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

describe('formatEnvironmentInfo domains', () => {
  it('lists the custom URLs of a service, or its OrbStack hostname', () => {
    expect(formatEnvironmentInfo({
      name: 'shop',
      branch: 'shop',
      status: 'ready',
      path: '/shop',
      projectName: 'p',
      containers: [
        {
          ...container('database', 'running', 'Up 1 minute'),
          address: { hostname: 'database.p.orb.local', urls: [] },
        },
        {
          ...container('web', 'running', 'Up 1 minute'),
          address: {
            hostname: 'web.p.orb.local',
            urls: ['https://shop.orb.local', 'https://de.shop.orb.local'],
          },
        },
      ],
      volumes: {},
    }).split('\n').slice(-8)).toEqual([
      '  ● web       Up 1 minute',
      '',
      'Domains',
      '  database  database.p.orb.local',
      '  web       https://shop.orb.local',
      '            https://de.shop.orb.local',
      '',
      'Volumes  none',
    ])
  })
})

describe('formatMainCheckout', () => {
  it('shows the main checkout and the services, domains and ports of its project', () => {
    expect(formatMainCheckout({
      path: '/shop',
      branch: 'trunk',
      projectDirectory: '/shop',
      projectName: 'shop',
      configFiles: ['/shop/compose.yml'],
      dockerStatus: 'running',
      containers: [
        {
          ...container('web', 'running', 'Up 1 minute', 'shop-web-1'),
          ports: [
            {
              hostIp: '0.0.0.0',
              hostPort: 8000,
              containerPort: 80,
              protocol: 'tcp',
            },
          ],
          address: {
            hostname: 'web.shop.orb.local',
            urls: ['https://shop.orb.local'],
          },
        },
      ],
    })).toBe([
      'Main checkout  /shop',
      'Branch         trunk',
      'Compose        shop',
      '',
      'Services',
      '  ● web  Up 1 minute',
      '',
      'Domains',
      '  web  https://shop.orb.local',
      '',
      'Ports',
      '  web  localhost:8000 → 80/tcp',
    ].join('\n'))
  })

  it('says how to start a project that does not exist yet, in the host checkout of a nested repository', () => {
    expect(formatMainCheckout({
      path: '/shop/custom/plugins/demo',
      projectDirectory: '/shop',
      configFiles: [],
      dockerStatus: 'missing',
      containers: [],
    })).toBe([
      'Main checkout  /shop/custom/plugins/demo',
      'Branch         (detached)',
      'Host           /shop',
      'Compose        none',
      '',
      'No Compose project runs in /shop yet. Start it with docker compose up -d there.',
    ].join('\n'))
  })
})

describe('formatMainCheckout error', () => {
  it('shows why no project could be picked, without services', () => {
    expect(formatMainCheckout({
      path: '/shop',
      branch: 'main',
      projectDirectory: '/shop',
      configFiles: [],
      dockerStatus: 'unknown',
      containers: [],
      error: 'Multiple Compose projects have containers in /shop: a, b.',
    })).toBe([
      'Main checkout  /shop',
      'Branch         main',
      'Compose        none',
      'Error          Multiple Compose projects have containers in /shop: a, b.',
    ].join('\n'))
  })
})

describe('formatEnvironmentInfo ports', () => {
  it('lists the published ports of each service with their host address', () => {
    expect(formatEnvironmentInfo({
      name: 'shop',
      branch: 'shop',
      status: 'ready',
      path: '/shop',
      projectName: 'p',
      containers: [
        {
          ...container('database', 'running', 'Up 1 minute'),
          ports: [
            {
              hostIp: '127.0.0.1',
              hostPort: 55002,
              containerPort: 3306,
              protocol: 'tcp',
            },
          ],
        },
        {
          ...container('web', 'running', 'Up 1 minute'),
          ports: [
            {
              hostIp: '0.0.0.0',
              hostPort: 55000,
              containerPort: 80,
              protocol: 'tcp',
            },
            {
              hostIp: '0.0.0.0',
              hostPort: 55001,
              containerPort: 443,
              protocol: 'tcp',
            },
          ],
        },
      ],
      volumes: {},
    }).split('\n').slice(-7)).toEqual([
      '',
      'Ports',
      '  database  127.0.0.1:55002 → 3306/tcp',
      '  web       localhost:55000 → 80/tcp',
      '            localhost:55001 → 443/tcp',
      '',
      'Volumes  none',
    ])
  })
})

describe('formatEnvironmentInfo status', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('marks an unknown or unusual status as a warning', () => {
    const info = {
      name: 'x',
      branch: 'x',
      path: '/x',
      projectName: 'p',
      containers: [],
      volumes: {},
    }
    expect(formatEnvironmentInfo(info)).toContain('Status    unknown')
    vi.stubEnv('NO_COLOR', undefined)
    withTTY(() => {
      expect(formatEnvironmentInfo({ ...info, status: 'creating' })).toContain('Status    \u001B[33mcreating\u001B[39m')
    })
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
