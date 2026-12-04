import type { Container } from './cli.js'
import { describe, expect, it } from 'vitest'
import { composeTargets, containerLabels, containerSummary, firstLine, listContainers, messageTooltip, presentContainer, urlTooltip, volumeTooltip } from './details.js'

function container(overrides: Partial<Container> = {}): Container {
  return {
    name: 'wt-1a2b3c-feature--login-app-1',
    service: 'app',
    state: 'running',
    status: 'Up 2 hours (healthy)',
    hostname: 'app.wt-1a2b3c-feature--login.orb.local',
    urls: ['https://feature--login.orb.local', 'https://admin.feature--login.orb.local'],
    ports: [
      {
        hostIp: '0.0.0.0',
        hostPort: 55001,
        containerPort: 80,
        protocol: 'tcp',
        address: 'localhost:55001',
      },
    ],
    ...overrides,
  }
}

describe('containerLabels', () => {
  it('names a container after its service, and tells the containers of one service apart', () => {
    const containers = [
      container(),
      container({ name: 'wt-1a2b3c-feature--login-app-run-3f2a1c9d8e7b' }),
      container({ name: 'wt-1a2b3c-feature--login-worker-1', service: 'worker' }),
      container({ name: 'custom-worker', service: 'worker' }),
      container({ name: 'database', service: 'database' }),
    ]
    expect(containerLabels(containers, 'wt-1a2b3c-feature--login')).toEqual([
      'app-1',
      'app-run-3f2a1c9d8e7b',
      'worker-1',
      'custom-worker',
      'database',
    ])
  })

  it('keeps the container name when the project is unknown', () => {
    expect(containerLabels([
      container(),
      container({ name: 'shop-app-2' }),
    ], null)).toEqual(['wt-1a2b3c-feature--login-app-1', 'shop-app-2'])
  })

  it('keeps a container name that is only the project prefix', () => {
    expect(containerLabels([
      container({ name: 'shop-' }),
      container({ name: 'shop-app-1' }),
    ], 'shop')).toEqual(['shop-', 'app-1'])
  })
})

describe('composeTargets', () => {
  it('finds a container by its service, and by its number when the service has several', () => {
    expect(composeTargets([
      container({ number: 1, oneOff: false }),
      container({
        name: 'wt-1a2b3c-feature--login-worker-1',
        service: 'worker',
        number: 1,
        oneOff: false,
      }),
      container({
        name: 'wt-1a2b3c-feature--login-worker-12',
        service: 'worker',
        number: 12,
        oneOff: false,
      }),
      container({
        name: 'shop_db',
        service: 'database',
        number: 1,
        oneOff: false,
      }),
    ])).toEqual([
      { service: 'app' },
      { service: 'worker', index: 1 },
      { service: 'worker', index: 12 },
      { service: 'database' },
    ])
  })

  it('leaves out one-off containers, which Compose cannot reach, whatever their name, and does not count them', () => {
    expect(composeTargets([
      container({ number: 1, oneOff: false }),
      container({ name: 'wt-1a2b3c-feature--login-migration', number: null, oneOff: true }),
      container({
        name: 'wt-1a2b3c-feature--login-migrate-run-77b1d04e5a2c',
        service: 'migrate',
        number: null,
        oneOff: true,
      }),
    ])).toEqual([
      { service: 'app' },
      undefined,
      undefined,
    ])
  })

  it('leaves out a container of a service with several when it has no number', () => {
    expect(composeTargets([
      container({
        name: 'wt-1a2b3c-feature--login-worker-1',
        service: 'worker',
        number: 1,
        oneOff: false,
      }),
      container({
        name: 'custom-worker',
        service: 'worker',
        number: null,
        oneOff: false,
      }),
    ])).toEqual([
      { service: 'worker', index: 1 },
      undefined,
    ])
  })

  it('finds only the container that is the only one of its service when wt reports no numbers', () => {
    const old = (overrides: Parameters<typeof container>[0]) => {
      const { number: _number, oneOff: _oneOff, ...rest } = container(overrides)
      return rest
    }
    expect(composeTargets([
      old({}),
      old({ name: 'wt-1a2b3c-feature--login-worker-1', service: 'worker' }),
      old({ name: 'wt-1a2b3c-feature--login-worker-2', service: 'worker' }),
      old({ name: 'wt-1a2b3c-feature--login-migrate-run-77b1d04e5a2c', service: 'migrate' }),
    ])).toEqual([
      { service: 'app' },
      undefined,
      undefined,
      { service: 'migrate' },
    ])
  })
})

describe('listContainers', () => {
  it('lists the containers in the order of wt info, with their labels and targets', () => {
    const app = container({ number: 1, oneOff: false })
    const run = container({ name: 'wt-1a2b3c-feature--login-app-run-3f2a1c9d8e7b', number: null, oneOff: true })
    const database = container({
      name: 'wt-1a2b3c-feature--login-database-1',
      service: 'database',
      number: 1,
      oneOff: false,
    })
    expect(listContainers({
      containers: [app, run, database],
      projectName: 'wt-1a2b3c-feature--login',
    })).toEqual([
      {
        container: app,
        label: 'app-1',
        target: { service: 'app' },
      },
      { container: run, label: 'app-run-3f2a1c9d8e7b', target: undefined },
      {
        container: database,
        label: 'database',
        target: { service: 'database' },
      },
    ])
  })
})

describe('presentContainer', () => {
  it('shows a running service with its ports, URLs and OrbStack hostname', () => {
    expect(presentContainer(container({
      ports: [
        {
          hostIp: '0.0.0.0',
          hostPort: 55001,
          containerPort: 80,
          protocol: 'tcp',
          address: 'localhost:55001',
        },
        {
          hostIp: '0.0.0.0',
          hostPort: 55001,
          containerPort: 80,
          protocol: 'udp',
          address: 'localhost:55001',
        },
        {
          hostIp: '127.0.0.1',
          hostPort: 55443,
          containerPort: 443,
          protocol: 'tcp',
          address: '127.0.0.1:55443',
        },
      ],
    }), 'app')).toEqual({
      label: 'app',
      description: 'localhost:55001, 127.0.0.1:55443',
      accessibilityLabel: 'app, Up 2 hours (healthy), localhost:55001, 127.0.0.1:55443',
      icon: { id: 'circle-filled', color: 'testing.iconPassed' },
      contextValue: 'service.running.url',
      tooltip: {
        title: 'app',
        sections: [
          [
            {
              label: 'Container',
              values: [
                {
                  text: 'wt-1a2b3c-feature--login-app-1',
                  copy: { name: 'Container' },
                },
              ],
            },
            {
              label: 'Status',
              values: [
                { text: 'Up 2 hours (healthy)' },
              ],
            },
            {
              label: 'Port',
              values: [
                {
                  text: 'localhost:55001 → 80',
                  copy: { name: 'Port', value: 'localhost:55001' },
                },
              ],
            },
            {
              label: 'Port',
              values: [
                {
                  text: 'localhost:55001 → 80/udp',
                  copy: { name: 'Port', value: 'localhost:55001' },
                },
              ],
            },
            {
              label: 'Port',
              values: [
                {
                  text: '127.0.0.1:55443 → 443',
                  copy: { name: 'Port', value: '127.0.0.1:55443' },
                },
              ],
            },
            {
              label: 'Hostname',
              values: [
                {
                  text: 'app.wt-1a2b3c-feature--login.orb.local',
                  copy: { name: 'Hostname' },
                },
              ],
            },
            {
              label: 'URL',
              values: [
                {
                  text: 'https://feature--login.orb.local',
                  opens: 'url',
                  copy: { name: 'URL' },
                },
              ],
            },
            {
              label: 'URL',
              values: [
                {
                  text: 'https://admin.feature--login.orb.local',
                  opens: 'url',
                  copy: { name: 'URL' },
                },
              ],
            },
          ],
        ],
      },
    })
  })

  it('leaves out what a stopped container without OrbStack does not have', () => {
    const presentation = presentContainer(container({
      state: 'exited',
      status: 'Exited (0) 2 days ago',
      hostname: null,
      urls: [],
      ports: [],
    }), 'worker-2')
    expect(presentation).toMatchObject({
      label: 'worker-2',
      description: '',
      accessibilityLabel: 'worker-2, Exited (0) 2 days ago',
      contextValue: 'service.exited',
    })
    expect(presentation.tooltip.sections[0].map(line => line.label)).toEqual(['Container', 'Status'])
  })

  it('marks a container without a Compose target in the context value', () => {
    expect(presentContainer(container(), 'app-run-3f2a1c9d8e7b', true).contextValue).toBe('service.running.url.untargeted')
    expect(presentContainer(container({ state: 'exited', urls: [] }), 'app-run-3f2a1c9d8e7b', true).contextValue).toBe('service.exited.untargeted')
  })

  it.each([
    [
      'running',
      'Up 2 hours',
      { id: 'circle-filled', color: 'testing.iconPassed' },
    ],
    [
      'running',
      'Up 5 seconds (health: starting)',
      { id: 'circle-filled', color: 'list.warningForeground' },
    ],
    [
      'running',
      'Up 2 minutes (unhealthy)',
      { id: 'circle-filled', color: 'list.errorForeground' },
    ],
    [
      'restarting',
      'Restarting (1) 3 seconds ago',
      { id: 'loading~spin', color: 'charts.blue' },
    ],
    [
      'removing',
      'Removal In Progress',
      { id: 'loading~spin', color: 'charts.blue' },
    ],
    [
      'exited',
      'Exited (0) 2 days ago',
      { id: 'circle-outline', color: 'disabledForeground' },
    ],
    [
      'exited',
      'Exited (143) 2 days ago',
      { id: 'circle-outline', color: 'list.errorForeground' },
    ],
    [
      'created',
      'Created',
      { id: 'circle-outline', color: 'disabledForeground' },
    ],
    [
      'paused',
      'Up 2 hours (Paused)',
      { id: 'circle-outline', color: 'disabledForeground' },
    ],
    [
      'dead',
      'Dead',
      { id: 'circle-outline', color: 'list.errorForeground' },
    ],
    [
      'frozen',
      'Frozen',
      { id: 'question' },
    ],
  ])('draws a container in state %s with status %s', (state, status, icon) => {
    expect(presentContainer(container({ state, status }), 'app').icon).toEqual(icon)
  })
})

describe('containerSummary', () => {
  it('shows the icon, label, status and ports of a container on one line', () => {
    expect(containerSummary(container({ status: 'Up 1 minute (health: starting)' }), 'app')).toEqual({
      icon: 'circle-filled',
      iconColor: 'list.warningForeground',
      label: 'app',
      values: [
        { text: 'Up 1 minute (health: starting)' },
        {
          text: 'localhost:55001 → 80',
          copy: { name: 'Port', value: 'localhost:55001' },
        },
      ],
    })
  })
})

describe('row tooltips', () => {
  it('names the service of a URL and links the URL', () => {
    expect(urlTooltip('app', 'https://feature--login.orb.local')).toEqual({
      title: 'app',
      sections: [
        [
          {
            label: 'URL',
            values: [
              {
                text: 'https://feature--login.orb.local',
                opens: 'url',
                copy: { name: 'URL' },
              },
            ],
          },
        ],
      ],
    })
  })

  it('shows the Docker volume of a volume', () => {
    expect(volumeTooltip('db-data', 'wt-1a2b3c-feature--login-0f8e2c1a')).toEqual({
      title: 'db-data',
      sections: [
        [
          {
            label: 'Docker volume',
            values: [
              {
                text: 'wt-1a2b3c-feature--login-0f8e2c1a',
                copy: { name: 'Docker volume' },
              },
            ],
          },
        ],
      ],
    })
  })

  it('shows the whole message of an error', () => {
    expect(messageTooltip('Setup failed', 'hook failed (1):\nnpm ERR! missing script')).toEqual({
      title: 'Setup failed',
      sections: [
        [
          {
            values: [
              {
                text: 'hook failed (1):\nnpm ERR! missing script',
                copy: { name: 'Message' },
              },
            ],
          },
        ],
      ],
    })
  })
})

describe('firstLine', () => {
  it('labels a row with the first line of a message', () => {
    expect(firstLine('\n  hook failed (1):  \nnpm ERR! missing script\n')).toBe('hook failed (1):')
  })
})
