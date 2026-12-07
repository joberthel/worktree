import { describe, expect, it } from 'vitest'
import { environmentInfoJson, environmentListJson, formatJson, mainCheckoutJson } from './json-output.js'

describe('json output', () => {
  it('maps missing list values to null', () => {
    expect(environmentListJson([
      {
        name: 'attached',
        branch: 'topic',
        path: '/attached',
        dockerStatus: 'missing',
        projectName: '-',
      },
    ])).toEqual([
      {
        name: 'attached',
        branch: 'topic',
        path: '/attached',
        status: null,
        step: null,
        startedAt: null,
        dockerStatus: 'missing',
        projectName: null,
        url: null,
        host: null,
        nested: null,
      },
    ])
  })

  it('keeps the main URL of a listed environment', () => {
    expect(environmentListJson([
      {
        name: 'feature',
        branch: 'feature',
        dockerStatus: 'running',
        projectName: 'wt-feature',
        url: 'https://feature.orb.local',
      },
    ])).toEqual([
      expect.objectContaining({ url: 'https://feature.orb.local' }),
    ])
  })

  it('reports the step and start of a running operation', () => {
    const running = {
      name: 'feature',
      branch: 'feature',
      path: '/feature',
      status: 'creating',
      step: 'Copying configured files',
      startedAt: '2026-12-04T10:00:00.000Z',
      projectName: 'wt-feature',
    }
    expect(environmentListJson([
      { ...running, dockerStatus: 'missing' },
    ])).toEqual([
      expect.objectContaining({ status: 'creating', step: 'Copying configured files', startedAt: '2026-12-04T10:00:00.000Z' }),
    ])
    expect(environmentInfoJson({ ...running, containers: [], volumes: {} })).toEqual(
      expect.objectContaining({ status: 'creating', step: 'Copying configured files', startedAt: '2026-12-04T10:00:00.000Z' }),
    )
  })

  it('reports the OrbStack hostname and URLs of a container', () => {
    expect(environmentInfoJson({
      name: 'feature',
      branch: 'feature',
      path: '/feature',
      projectName: 'wt-feature',
      containers: [
        {
          name: 'wt-feature-web-1',
          service: 'web',
          number: 1,
          oneOff: false,
          state: 'running',
          status: 'Up 2 minutes',
          domains: ['feature.orb.local'],
          ports: [
            {
              hostIp: '0.0.0.0',
              hostPort: 55000,
              containerPort: 80,
              protocol: 'tcp',
            },
          ],
          address: {
            hostname: 'web.wt-feature.orb.local',
            urls: ['https://feature.orb.local'],
          },
        },
      ],
      volumes: {},
    }).containers).toEqual([
      {
        name: 'wt-feature-web-1',
        service: 'web',
        number: 1,
        oneOff: false,
        state: 'running',
        status: 'Up 2 minutes',
        hostname: 'web.wt-feature.orb.local',
        urls: ['https://feature.orb.local'],
        ports: [
          {
            hostIp: '0.0.0.0',
            hostPort: 55000,
            containerPort: 80,
            protocol: 'tcp',
            address: 'localhost:55000',
          },
        ],
      },
    ])
  })

  it('keeps only the documented container fields and leaves host null for an own environment', () => {
    expect(environmentInfoJson({
      name: 'topic',
      branch: '',
      path: '/topic',
      status: 'failed',
      projectName: 'wt-topic',
      error: 'copy failed',
      containers: [
        {
          name: 'wt-topic-app-1',
          service: 'app',
          number: 1,
          oneOff: false,
          state: 'running',
          status: 'Up 2 minutes',
          ports: [],
          extra: 'internal',
        } as never,
      ],
      volumes: { db: 'db-clone' },
    })).toEqual({
      name: 'topic',
      branch: null,
      path: '/topic',
      status: 'failed',
      step: null,
      startedAt: null,
      projectName: 'wt-topic',
      error: 'copy failed',
      host: null,
      nested: null,
      containers: [
        {
          name: 'wt-topic-app-1',
          service: 'app',
          number: 1,
          oneOff: false,
          state: 'running',
          status: 'Up 2 minutes',
          hostname: null,
          urls: [],
          ports: [],
        },
      ],
      volumes: { db: 'db-clone' },
    })
  })

  it('reports the number of a container as --index takes it, and none for a one-off container or without the label', () => {
    const container = {
      service: 'app',
      state: 'running',
      status: 'Up 2 minutes',
      domains: [],
      ports: [],
    }
    expect(environmentInfoJson({
      name: 'topic',
      branch: 'topic',
      path: '/topic',
      projectName: 'wt-topic',
      containers: [
        {
          ...container,
          name: 'wt-topic-app-2',
          number: 2,
          oneOff: false,
        },
        { ...container, name: 'wt-topic-app-run-3f2a1c9d8e7b', oneOff: true },
        {
          ...container,
          name: 'wt-topic-app-run-0a1b2c3d4e5f',
          number: 1,
          oneOff: true,
        },
        { ...container, name: 'loose', oneOff: false },
      ],
      volumes: {},
    }).containers.map(({ name, number, oneOff }) => ({ name, number, oneOff }))).toEqual([
      { name: 'wt-topic-app-2', number: 2, oneOff: false },
      { name: 'wt-topic-app-run-3f2a1c9d8e7b', number: null, oneOff: true },
      { name: 'wt-topic-app-run-0a1b2c3d4e5f', number: null, oneOff: true },
      { name: 'loose', number: null, oneOff: false },
    ])
  })

  it('keeps the host of an attached worktree', () => {
    expect(environmentInfoJson({
      name: 'nested',
      branch: 'topic',
      path: '/nested',
      status: 'ready',
      projectName: '-',
      host: {
        name: 'main',
        path: '-',
        repository: '/main',
        gitCommonDir: '/main/.git',
      },
      containers: [],
      volumes: {},
    })).toMatchObject({
      projectName: null,
      error: null,
      host: {
        name: 'main',
        path: null,
        repository: '/main',
        gitCommonDir: '/main/.git',
      },
      nested: null,
    })
  })

  it('reports the host of a listed attached worktree', () => {
    expect(environmentListJson([
      {
        name: 'topic',
        branch: 'topic',
        dockerStatus: 'missing',
        projectName: '-',
        host: {
          name: 'demo/topic',
          path: '-',
          repository: '/shop',
          gitCommonDir: '/shop/.git',
          extra: 'internal',
        } as never,
      },
    ])).toEqual([
      expect.objectContaining({
        host: {
          name: 'demo/topic',
          path: null,
          repository: '/shop',
          gitCommonDir: '/shop/.git',
        },
        nested: null,
      }),
    ])
  })

  it('reports the nested worktree that a host environment runs', () => {
    const nested = {
      repository: '/plugin',
      gitCommonDir: '/plugin/.git',
      name: 'topic',
      path: '/worktrees/plugin--topic/custom/plugins/plugin',
    }
    const expected = { ...nested }
    expect(environmentListJson([
      {
        name: 'plugin/topic',
        branch: 'topic',
        dockerStatus: 'running',
        projectName: 'wt-plugin--topic',
        nested: { ...nested, extra: 'internal' } as never,
      },
    ])).toEqual([
      expect.objectContaining({ nested: expected }),
    ])
    expect(environmentInfoJson({
      name: 'plugin/topic',
      branch: 'topic',
      path: '/worktrees/plugin--topic',
      projectName: 'wt-plugin--topic',
      nested,
      containers: [],
      volumes: {},
    })).toMatchObject({ host: null, nested: expected })
  })
})

describe('mainCheckoutJson', () => {
  it('reports the main checkout with the containers in the shape of wt info', () => {
    expect(mainCheckoutJson({
      path: '/shop',
      branch: 'trunk',
      projectDirectory: '/shop',
      projectName: 'shop',
      configFiles: ['/shop/compose.yml'],
      dockerStatus: 'running',
      containers: [
        {
          name: 'shop-web-1',
          service: 'web',
          number: 1,
          oneOff: false,
          state: 'running',
          status: 'Up 2 minutes',
          domains: [],
          ports: [
            {
              hostIp: '127.0.0.1',
              hostPort: 8000,
              containerPort: 80,
              protocol: 'tcp',
            },
          ],
        },
      ],
    })).toEqual({
      path: '/shop',
      branch: 'trunk',
      projectDirectory: '/shop',
      projectName: 'shop',
      configFiles: ['/shop/compose.yml'],
      dockerStatus: 'running',
      error: null,
      containers: [
        {
          name: 'shop-web-1',
          service: 'web',
          number: 1,
          oneOff: false,
          state: 'running',
          status: 'Up 2 minutes',
          hostname: null,
          urls: [],
          ports: [
            {
              hostIp: '127.0.0.1',
              hostPort: 8000,
              containerPort: 80,
              protocol: 'tcp',
              address: '127.0.0.1:8000',
            },
          ],
        },
      ],
    })
  })

  it('reports a checkout without a project and a detached branch as null', () => {
    expect(mainCheckoutJson({
      path: '/shop',
      projectDirectory: '/shop',
      configFiles: [],
      dockerStatus: 'missing',
      containers: [],
    })).toEqual({
      path: '/shop',
      branch: null,
      projectDirectory: '/shop',
      projectName: null,
      configFiles: [],
      dockerStatus: 'missing',
      error: null,
      containers: [],
    })
  })

  it('reports why no project could be picked', () => {
    expect(mainCheckoutJson({
      path: '/shop',
      branch: 'main',
      projectDirectory: '/shop',
      configFiles: [],
      dockerStatus: 'unknown',
      containers: [],
      error: 'Multiple Compose projects have containers in /shop: a, b.',
    })).toMatchObject({
      projectName: null,
      dockerStatus: 'unknown',
      error: 'Multiple Compose projects have containers in /shop: a, b.',
    })
  })
})

describe('formatJson', () => {
  it('formats JSON with two-space indentation', () => {
    expect(formatJson({ name: 'topic', host: null })).toBe('{\n  "name": "topic",\n  "host": null\n}')
  })
})
