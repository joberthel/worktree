import type { Environment } from './cli.js'
import { describe, expect, it } from 'vitest'
import { contains, presentEnvironment } from './environments.js'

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
      contextValue: 'environment.running',
      tooltip: {
        title: 'feature/login',
        fields: [
          { label: 'Branch', value: 'feature/login', copy: true },
          { label: 'State', value: 'running' },
          {
            label: 'Path',
            value: '/code/worktrees/feature--login',
            opens: 'folder',
            copy: true,
          },
          { label: 'Compose project', value: 'wt-1a2b3c-feature--login', copy: true },
          {
            label: 'URL',
            value: 'https://feature--login.orb.local',
            opens: 'url',
            copy: true,
          },
        ],
      },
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

  it('marks a detached checkout and leaves out what wt does not know', () => {
    const presentation = presentEnvironment(environment({
      branch: null,
      path: null,
      projectName: null,
      url: null,
      dockerStatus: 'stopped',
    }), false)
    expect(presentation.description).toBe('detached')
    expect(presentation.tooltip.fields).toEqual([
      { label: 'Branch', value: 'detached' },
      { label: 'State', value: 'stopped' },
    ])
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
