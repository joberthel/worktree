import { describe, expect, it } from 'vitest'
import { environmentInfoJson, environmentListJson } from './json-output.js'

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

  it('splits container lines and leaves host null for an own environment', () => {
    expect(environmentInfoJson({
      name: 'topic',
      branch: '',
      path: '/topic',
      status: 'failed',
      projectName: 'wt-topic',
      error: 'copy failed',
      containers: ['wt-topic-app-1\tUp 2 minutes', 'bare'],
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
        { name: 'wt-topic-app-1', status: 'Up 2 minutes' },
        { name: 'bare', status: '' },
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
