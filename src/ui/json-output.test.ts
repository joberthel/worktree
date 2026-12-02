import { describe, expect, it } from 'vitest'
import { environmentInfoJson, environmentListJson, formatJson } from './json-output.js'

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
        dockerStatus: 'missing',
        projectName: null,
        url: null,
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
      projectName: 'wt-topic',
      error: 'copy failed',
      host: null,
      containers: [
        {
          name: 'wt-topic-app-1',
          service: 'app',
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

  it('keeps the host of an attached worktree', () => {
    expect(environmentInfoJson({
      name: 'nested',
      branch: 'topic',
      path: '/nested',
      status: 'ready',
      projectName: '-',
      host: { name: 'main', path: '-' },
      containers: [],
      volumes: {},
    })).toMatchObject({
      projectName: null,
      error: null,
      host: { name: 'main', path: null },
    })
  })
})

describe('formatJson', () => {
  it('formats JSON with two-space indentation', () => {
    expect(formatJson({ name: 'topic', host: null })).toBe('{\n  "name": "topic",\n  "host": null\n}')
  })
})
