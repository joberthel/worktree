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
