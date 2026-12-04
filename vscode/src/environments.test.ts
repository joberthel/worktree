import type { Container, Environment, EnvironmentInfo } from './cli.js'
import { describe, expect, it } from 'vitest'
import { WtError } from './cli.js'
import { contains, environmentTooltip, presentEnvironment, presentStatus, shownState, showsDetails, statusTextLimit } from './environments.js'

function environment(overrides: Partial<Environment> = {}): Environment {
  return {
    name: 'feature/login',
    branch: 'feature/login',
    path: '/code/worktrees/feature--login',
    status: 'ready',
    dockerStatus: 'running',
    projectName: 'wt-1a2b3c-feature--login',
    url: 'https://feature--login.orb.local',
    ...overrides,
  }
}

function container(overrides: Partial<Container> = {}): Container {
  return {
    name: 'wt-1a2b3c-feature--login-app-1',
    service: 'app',
    state: 'running',
    status: 'Up 2 hours (healthy)',
    hostname: null,
    urls: [],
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

function info(overrides: Partial<EnvironmentInfo> = {}): EnvironmentInfo {
  return {
    name: 'feature/login',
    branch: 'feature/login',
    path: '/code/worktrees/feature--login',
    status: 'ready',
    projectName: 'wt-1a2b3c-feature--login',
    error: null,
    host: null,
    containers: [],
    volumes: {},
    ...overrides,
  }
}

describe('contains', () => {
  it.each([
    ['/code/worktrees/feature--login', '/code/worktrees/feature--login', true],
    ['/code/worktrees/feature--login', '/code/worktrees/feature--login/src', true],
    ['/code/worktrees/feature--login', '/code/worktrees/feature--login-2', false],
    ['/code/worktrees/feature--login', '/code/worktrees', false],
    ['/code/worktrees/feature--login', '/code/shop', false],
  ])('knows whether %s contains %s', (directory, path, expected) => {
    expect(contains(directory, path)).toBe(expected)
  })
})

describe('presentEnvironment', () => {
  it('shows the environment this window has open', () => {
    expect(presentEnvironment(environment(), true)).toEqual({
      label: 'feature/login',
      description: 'this window',
      accessibilityLabel: 'feature/login, running, this window',
      icon: { id: 'circle-filled', color: 'testing.iconPassed' },
      contextValue: 'environment.running.path.url.current',
    })
  })

  it.each([
    [
      { url: null },
      false,
      'environment.running.path',
    ],
    [
      { path: null, dockerStatus: 'stopped' },
      true,
      'environment.stopped.url.current',
    ],
    [
      { status: 'failed', path: null, url: null },
      false,
      'environment.failed',
    ],
  ])('flags what the menus need to know in the context value of %o', (overrides, current, contextValue) => {
    expect(presentEnvironment(environment(overrides), current).contextValue).toBe(contextValue)
  })

  it('shows an environment as busy while this window runs an operation on it', () => {
    expect(presentEnvironment(environment({ branch: 'main' }), false, 'stopping')).toMatchObject({
      accessibilityLabel: 'feature/login, stopping, main, feature--login.orb.local',
      icon: { id: 'loading~spin', color: 'charts.blue' },
      contextValue: 'environment.busy.path.url.operating',
    })
  })

  it('shows the host of the URL for other environments and leaves the state to the icon and the screen reader', () => {
    const presentation = presentEnvironment(environment({ dockerStatus: 'running (1 exited)' }), false)
    expect(presentation.description).toBe('feature--login.orb.local')
    expect(presentation.accessibilityLabel).toBe('feature/login, running (1 exited), feature--login.orb.local')
  })

  it('shows a URL that cannot be parsed as it is', () => {
    expect(presentEnvironment(environment({ url: 'feature--login' }), false).description).toBe('feature--login')
  })

  it('names the branch when it differs from the worktree name', () => {
    expect(presentEnvironment(environment({ name: 'review/payment-api', branch: 'feature/payment-api', status: 'failed' }), false).description)
      .toBe('feature/payment-api · feature--login.orb.local')
  })

  it('has no description without a different branch or a URL', () => {
    const presentation = presentEnvironment(environment({ url: null, dockerStatus: 'stopped' }), false)
    expect(presentation.description).toBe('')
    expect(presentation.accessibilityLabel).toBe('feature/login, stopped')
  })

  it('marks a detached checkout', () => {
    expect(presentEnvironment(environment({ branch: null }), false).description).toBe('detached · feature--login.orb.local')
  })

  it.each([
    [
      'ready',
      'stopped',
      { id: 'circle-outline', color: 'disabledForeground' },
    ],
    [
      'ready',
      'finished',
      { id: 'pass', color: 'disabledForeground' },
    ],
    [
      'ready',
      'missing',
      { id: 'warning', color: 'list.warningForeground' },
    ],
    [
      'creating',
      'missing',
      { id: 'loading~spin', color: 'charts.blue' },
    ],
    [
      'failed',
      'missing',
      { id: 'error', color: 'list.errorForeground' },
    ],
    [
      'ready',
      'paused',
      { id: 'question' },
    ],
  ])('draws status %s with Docker status %s', (status, dockerStatus, icon) => {
    expect(presentEnvironment(environment({ status, dockerStatus }), false).icon).toEqual(icon)
  })
})

describe('shownState', () => {
  it('is the state from wt, or what this window is doing to the environment', () => {
    expect(shownState(environment({ dockerStatus: 'running (1 exited)' }))).toEqual({ label: 'running (1 exited)', kind: 'running' })
    expect(shownState(environment(), 'restarting')).toEqual({ label: 'restarting', kind: 'busy' })
  })
})

describe('presentStatus', () => {
  it('shows the icon of the state, the name, and the host of the URL', () => {
    expect(presentStatus(environment())).toEqual({
      text: '$(circle-filled) feature/login · feature--login.orb.local',
      accessibilityLabel: 'feature/login, running, feature--login.orb.local',
    })
  })

  it('leaves out the host when it does not fit', () => {
    const name = 'feature/NEXT-12345-checkout'
    const fits = `${name} · ${'x'.repeat(statusTextLimit - name.length - 3)}`
    expect(presentStatus(environment({ name, url: `https://${fits.slice(name.length + 3)}` })).text).toBe(`$(circle-filled) ${fits}`)
    const presentation = presentStatus(environment({ name, url: 'https://feature--next-12345-checkout.orb.local' }))
    expect(presentation.text).toBe(`$(circle-filled) ${name}`)
    expect(presentation.accessibilityLabel).toBe(`${name}, running, feature--next-12345-checkout.orb.local`)
  })

  it.each([
    [
      { dockerStatus: 'stopped', url: null },
      undefined,
      '$(circle-outline) feature/login',
      'feature/login, stopped',
    ],
    [
      { status: 'failed' },
      undefined,
      '$(error) feature/login · feature--login.orb.local',
      'feature/login, failed, feature--login.orb.local',
    ],
    [
      {},
      'stopping',
      '$(loading~spin) feature/login · feature--login.orb.local',
      'feature/login, stopping, feature--login.orb.local',
    ],
  ])('draws %o with activity %s by the shape of its icon', (overrides, activity, text, accessibilityLabel) => {
    expect(presentStatus(environment(overrides), activity)).toEqual({ text, accessibilityLabel })
  })

  it('shows icons in a host as text', () => {
    expect(presentStatus(environment({ url: 'https://$(trash).orb.local' })).text).toBe('$(circle-filled) feature/login · \\$(trash).orb.local')
  })
})

describe('showsDetails', () => {
  it.each([
    ['ready', 'running', true],
    ['ready', 'missing', true],
    ['failed', 'missing', true],
    ['creating', 'missing', false],
    ['resetting', 'running', false],
    ['removing', 'stopped', false],
  ])('knows whether an environment with status %s and Docker status %s has services to show', (status, dockerStatus, expected) => {
    expect(showsDetails(environment({ status, dockerStatus }))).toBe(expected)
  })
})

describe('environmentTooltip', () => {
  it('shows what wt ls reports until wt info has answered', () => {
    expect(environmentTooltip(environment())).toEqual({
      title: 'feature/login',
      sections: [
        [
          {
            label: 'Branch',
            values: [
              {
                text: 'feature/login',
                copy: { name: 'Branch' },
              },
            ],
          },
          {
            label: 'State',
            values: [
              { text: 'running' },
            ],
          },
          {
            label: 'Path',
            values: [
              {
                text: '/code/worktrees/feature--login',
                opens: 'folder',
                copy: { name: 'Path' },
              },
            ],
          },
          {
            label: 'Compose project',
            values: [
              {
                text: 'wt-1a2b3c-feature--login',
                copy: { name: 'Compose project' },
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
        ],
        [],
      ],
    })
  })

  it('adds the volumes and a line per service from wt info', () => {
    const tooltip = environmentTooltip(environment(), info({
      containers: [
        container(),
        container({
          name: 'wt-1a2b3c-feature--login-worker-1',
          service: 'worker',
          status: 'Up 2 hours',
          ports: [],
        }),
        container({
          name: 'wt-1a2b3c-feature--login-worker-2',
          service: 'worker',
          state: 'exited',
          status: 'Exited (143) 2 days ago',
          ports: [],
        }),
      ],
      volumes: {
        'db-data': 'wt-1a2b3c-feature--login-0f8e2c1a',
        'search-data': 'wt-1a2b3c-feature--login-77b1d04e',
      },
    }))
    expect(tooltip.sections[0].at(-1)).toEqual({
      label: 'Volumes',
      values: [
        {
          text: 'db-data',
          copy: { name: 'Docker volume', value: 'wt-1a2b3c-feature--login-0f8e2c1a' },
        },
        {
          text: 'search-data',
          copy: { name: 'Docker volume', value: 'wt-1a2b3c-feature--login-77b1d04e' },
        },
      ],
    })
    expect(tooltip.sections[1]).toEqual([
      {
        icon: 'circle-filled',
        iconColor: 'testing.iconPassed',
        label: 'app',
        values: [
          { text: 'Up 2 hours (healthy)' },
          {
            text: 'localhost:55001 → 80',
            copy: { name: 'Port', value: 'localhost:55001' },
          },
        ],
      },
      {
        icon: 'circle-filled',
        iconColor: 'testing.iconPassed',
        label: 'worker-1',
        values: [
          { text: 'Up 2 hours' },
        ],
      },
      {
        icon: 'circle-outline',
        iconColor: 'list.errorForeground',
        label: 'worker-2',
        values: [
          { text: 'Exited (143) 2 days ago' },
        ],
      },
    ])
  })

  it('shows why the setup failed after the state, and the host after the path', () => {
    const tooltip = environmentTooltip(environment({ status: 'failed', dockerStatus: 'missing', url: null }), info({
      status: 'failed',
      error: 'worktree.after_create hook failed (1): npm ERR!\nnpm ERR! missing script: seed',
      host: { name: 'swagexample/feature/checkout', path: '/code/worktrees/swagexample--feature--checkout' },
    }))
    expect(tooltip.sections[0].map(line => line.label)).toEqual([
      'Branch',
      'State',
      'Error',
      'Path',
      'Host',
      'Compose project',
    ])
    expect(tooltip.sections[0][2]).toEqual({
      label: 'Error',
      values: [
        {
          text: 'worktree.after_create hook failed (1): npm ERR!',
          copy: { name: 'Error', value: 'worktree.after_create hook failed (1): npm ERR!\nnpm ERR! missing script: seed' },
        },
      ],
    })
    expect(tooltip.sections[0][4]).toEqual({
      label: 'Host',
      values: [
        { text: 'swagexample/feature/checkout' },
        {
          text: '/code/worktrees/swagexample--feature--checkout',
          opens: 'folder',
          copy: { name: 'Host path' },
        },
      ],
    })
    expect(tooltip.sections[1]).toEqual([])
  })

  it('names a host whose worktree is gone', () => {
    const tooltip = environmentTooltip(environment(), info({
      host: { name: 'swagexample/feature/checkout', path: null },
    }))
    expect(tooltip.sections[0].find(line => line.label === 'Host')).toEqual({
      label: 'Host',
      values: [
        { text: 'swagexample/feature/checkout' },
      ],
    })
  })

  it('says why wt info failed in place of the services', () => {
    const tooltip = environmentTooltip(environment(), new WtError('command_failed', 'docker ps failed (1): Cannot connect to the Docker daemon'))
    expect(tooltip.sections[0].map(line => line.label)).toEqual([
      'Branch',
      'State',
      'Path',
      'Compose project',
      'URL',
    ])
    expect(tooltip.sections[1]).toEqual([
      {
        icon: 'warning',
        label: 'Services',
        values: [
          { text: 'docker ps failed (1): Cannot connect to the Docker daemon' },
        ],
      },
    ])
  })

  it('shows a detached checkout and leaves out what wt does not know', () => {
    const tooltip = environmentTooltip(environment({
      branch: null,
      path: null,
      projectName: null,
      url: null,
      dockerStatus: 'stopped',
    }), info())
    expect(tooltip.sections).toEqual([
      [
        {
          label: 'Branch',
          values: [
            { text: 'detached' },
          ],
        },
        {
          label: 'State',
          values: [
            { text: 'stopped' },
          ],
        },
      ],
      [],
    ])
  })
})
