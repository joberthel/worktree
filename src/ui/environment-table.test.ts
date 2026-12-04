import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatEnvironmentTable } from './environment-table.js'

const items = [
  {
    name: 'fix/mail',
    branch: 'fix/mail',
    dockerStatus: 'stopped',
    projectName: 'wt-repo-fix--mail',
  },
  {
    name: 'feature/image-loading',
    branch: 'topic',
    dockerStatus: 'running',
    projectName: 'wt-repo-feature--image-loading',
  },
  {
    name: 'old',
    branch: 'a-much-longer-branch-name',
    dockerStatus: 'missing',
    projectName: 'wt-repo-old',
  },
]

function withTTY(value: boolean, run: () => void) {
  const descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value })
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

describe('environment table', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('aligns every column under its header', () => {
    withTTY(false, () => {
      expect(formatEnvironmentTable(items).split('\n')).toEqual([
        'NAME                   BRANCH                     STATE      PROJECT',
        'fix/mail               fix/mail                   ○ stopped  wt-repo-fix--mail',
        'feature/image-loading  topic                      ● running  wt-repo-feature--image-loading',
        'old                    a-much-longer-branch-name  ! missing  wt-repo-old',
      ])
    })
  })

  it('keeps the header wider than short values', () => {
    withTTY(false, () => {
      expect(formatEnvironmentTable([
        {
          name: 'a',
          branch: 'b',
          dockerStatus: 'up',
          projectName: 'p',
        },
      ]).split('\n')).toEqual([
        'NAME  BRANCH  STATE  PROJECT',
        'a     b       ! up   p',
      ])
    })
  })

  it('colors only the state cell so the visible alignment is unchanged', () => {
    vi.stubEnv('NO_COLOR', undefined)
    withTTY(true, () => {
      const lines = formatEnvironmentTable(items).split('\n')
      expect(lines[1]).toBe('fix/mail               fix/mail                   \u001B[33m○ stopped\u001B[39m  wt-repo-fix--mail')
      expect(lines[2]).toContain('\u001B[32m● running\u001B[39m  wt-repo')
      expect(lines[3]).toContain('\u001B[31m! missing\u001B[39m  wt-repo-old')
      expect(lines[0]).not.toContain('\u001B')
    })
  })

  it('marks running environments with exited containers as running and finished ones without a color', () => {
    vi.stubEnv('NO_COLOR', undefined)
    withTTY(true, () => {
      const lines = formatEnvironmentTable([
        {
          name: 'a',
          branch: 'a',
          dockerStatus: 'running (1 exited)',
          projectName: 'p',
        },
        {
          name: 'b',
          branch: 'b',
          dockerStatus: 'finished',
          projectName: 'p',
        },
      ]).split('\n')
      expect(lines[1]).toBe('a     a       \u001B[32m● running (1 exited)\u001B[39m  p')
      expect(lines[2]).toBe(`b     b       ○ finished${' '.repeat(12)}p`)
    })
  })

  it('shows a pending worktree state instead of the Docker state and marks a detached HEAD', () => {
    withTTY(false, () => {
      expect(formatEnvironmentTable([
        {
          name: 'a',
          branch: '',
          dockerStatus: 'running',
          status: 'creating',
          projectName: 'p',
        },
        {
          name: 'b',
          branch: 'b',
          dockerStatus: 'running',
          status: 'ready',
          projectName: 'p',
        },
      ]).split('\n')).toEqual([
        'NAME  BRANCH      STATE       PROJECT',
        'a     (detached)  ! creating  p',
        'b     b           ● running   p',
      ])
    })
  })

  it('adds a URL column when an environment has an OrbStack URL', () => {
    withTTY(false, () => {
      expect(formatEnvironmentTable([
        {
          name: 'shop',
          branch: 'shop',
          dockerStatus: 'running',
          projectName: 'wt-shop',
          url: 'https://shop.orb.local',
        },
        {
          name: 'api',
          branch: 'api',
          dockerStatus: 'stopped',
          projectName: 'p',
        },
      ]).split('\n')).toEqual([
        'NAME  BRANCH  STATE      PROJECT  URL',
        'shop  shop    ● running  wt-shop  https://shop.orb.local',
        'api   api     ○ stopped  p        -',
      ])
    })
  })
})
