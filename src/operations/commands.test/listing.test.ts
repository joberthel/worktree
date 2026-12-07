import type { AttachedState } from '../../state/store.js'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { environmentPath, inspectEnvironment, listEnvironmentNames, listEnvironments, resolveEnvironmentName, runningEnvironmentNames } from '../commands.js'
import { attachedState, cwd, environment, gitCommonDir, hostLink, setupMocks } from './harness.js'

const mocks = await vi.hoisted(async () => (await import('./harness.js')).commandsMocks())
vi.mock('../../git/repository.js', () => ({ repositoryInfo: mocks.repositoryInfo }))
vi.mock('../../docker/orbstack.js', () => ({ projectUrls: mocks.projectUrls }))
vi.mock('../../state/store.js', async () => (await import('./harness.js')).storeModule(mocks))
vi.mock('../attached.js', () => ({
  attachedHost: mocks.attachedHost,
  createAttached: mocks.createAttached,
  removeAttached: mocks.removeAttached,
  resetAttached: mocks.resetAttached,
}))
vi.mock('../create.js', () => ({
  createManagedEnvironment: mocks.createManagedEnvironment,
  withCreateContext: mocks.withCreateContext,
}))
vi.mock('../manage.js', () => mocks.manage)

setupMocks(mocks)

describe('resolveEnvironmentName', () => {
  let base: string

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), 'wt-commands-')))
  })

  afterEach(async () => rm(base, { recursive: true, force: true }))

  it('keeps an explicit name without looking at the repository', async () => {
    await expect(resolveEnvironmentName('feature', cwd)).resolves.toBe('feature')
    expect(mocks.repositoryInfo).not.toHaveBeenCalled()
  })

  it('names the attached worktree that contains the current checkout', async () => {
    const checkout = join(base, 'checkout')
    await mkdir(checkout)
    await symlink(checkout, join(base, 'alias'))
    mocks.repositoryInfo.mockResolvedValue({ root: checkout, gitCommonDir })
    mocks.attached.list.mockResolvedValue([
      attachedState('removed', {
        path: join(base, 'removed'),
      }),
      attachedState('current', {
        path: join(base, 'alias'),
      }),
    ])
    await expect(resolveEnvironmentName(undefined, checkout)).resolves.toBe('current')
    expect(mocks.manage.resolveEnvironmentName).not.toHaveBeenCalled()
  })

  it('falls back to the environments of the current repository', async () => {
    mocks.repositoryInfo.mockResolvedValue({ root: base, gitCommonDir })
    mocks.attached.list.mockResolvedValue([
      attachedState('elsewhere', {
        path: join(base, 'missing'),
      }),
    ])
    mocks.manage.resolveEnvironmentName.mockResolvedValue('own')
    await expect(resolveEnvironmentName(undefined, base)).resolves.toBe('own')
    expect(mocks.manage.resolveEnvironmentName).toHaveBeenCalledWith(undefined, base)
  })
})

describe('listEnvironments', () => {
  it('lists only the own environments when nothing is attached', async () => {
    const own = [
      { name: 'feature' },
    ]
    mocks.manage.listEnvironments.mockResolvedValue(own)
    await expect(listEnvironments(cwd)).resolves.toEqual(own)
    expect(mocks.manage.listEnvironments).toHaveBeenCalledWith(cwd)
    expect(mocks.manage.dockerStatuses).not.toHaveBeenCalled()
  })

  it('adds the main OrbStack URL of each Compose project', async () => {
    mocks.manage.listEnvironments.mockResolvedValue([
      { name: 'feature', projectName: 'wt-repo-feature' },
      { name: 'other', projectName: 'wt-repo-other' },
    ])
    mocks.projectUrls.mockResolvedValue(async (project: string) => project === 'wt-repo-feature'
      ? 'https://feature.orb.local'
      : undefined)
    expect(await listEnvironments(cwd)).toEqual([
      { name: 'feature', projectName: 'wt-repo-feature', url: 'https://feature.orb.local' },
      { name: 'other', projectName: 'wt-repo-other', url: undefined },
    ])
    expect(mocks.projectUrls).toHaveBeenCalledWith(cwd)
  })

  it('merges attached worktrees with the status of their host environment from one Docker status lookup', async () => {
    mocks.manage.listEnvironments.mockResolvedValue([
      { name: 'b-own', status: 'ready' },
    ])
    const ready = attachedState('c-ready')
    const failed = attachedState('a-failed', { status: 'failed' })
    const creating = attachedState('e-creating', { status: 'creating', step: 'Creating Git worktree', startedAt: '2026-12-04T10:00:00.000Z' })
    const orphaned = attachedState('d-orphaned')
    mocks.attached.list.mockResolvedValue([ready, failed, orphaned, creating])
    mocks.attachedHost.mockImplementation(async (state: AttachedState) => state === ready || state === creating
      ? environment('host', { status: 'resetting', step: 'Cloning fresh Docker volumes', startedAt: '2026-12-04T11:00:00.000Z' })
      : undefined)
    const dockerStatus = (project: string) => `running (${project})`
    mocks.manage.dockerStatuses.mockResolvedValue(dockerStatus)
    expect(await listEnvironments(cwd)).toEqual([
      {
        name: 'a-failed',
        branch: 'a-failed',
        path: '/plugin/a-failed',
        status: 'failed',
        projectName: '-',
        dockerStatus: 'missing',
        host: hostLink('host-a-failed', '-'),
      },
      { name: 'b-own', status: 'ready' },
      {
        name: 'c-ready',
        branch: 'c-ready',
        path: '/plugin/c-ready',
        status: 'resetting',
        step: 'Cloning fresh Docker volumes',
        startedAt: '2026-12-04T11:00:00.000Z',
        projectName: 'wt-repo-host',
        dockerStatus: 'running (wt-repo-host)',
        host: hostLink('host-c-ready', '/repo/host'),
      },
      {
        name: 'd-orphaned',
        branch: 'd-orphaned',
        path: '/plugin/d-orphaned',
        projectName: '-',
        dockerStatus: 'missing',
        host: hostLink('host-d-orphaned', '-'),
      },
      {
        name: 'e-creating',
        branch: 'e-creating',
        path: '/plugin/e-creating',
        status: 'creating',
        step: 'Creating Git worktree',
        startedAt: '2026-12-04T10:00:00.000Z',
        projectName: 'wt-repo-host',
        dockerStatus: 'running (wt-repo-host)',
        host: hostLink('host-e-creating', '/repo/host'),
      },
    ])
    expect(mocks.manage.dockerStatuses).toHaveBeenCalledOnce()
    expect(mocks.manage.dockerStatuses).toHaveBeenCalledWith(cwd)
    expect(mocks.manage.listEnvironments).toHaveBeenCalledWith(cwd, dockerStatus)
  })
})

describe('listEnvironmentNames', () => {
  it('lists the names and branches of own and attached worktrees in order', async () => {
    mocks.store.list.mockResolvedValue([
      environment('m-own'),
      environment('a-own', { branch: '' }),
    ])
    mocks.attached.list.mockResolvedValue([
      attachedState('b-attached'),
    ])
    await expect(listEnvironmentNames(cwd)).resolves.toEqual([
      { name: 'a-own', branch: '' },
      { name: 'b-attached', branch: 'b-attached' },
      { name: 'm-own', branch: 'm-own' },
    ])
    expect(mocks.storeDirectories).toEqual([gitCommonDir])
    expect(mocks.manage.dockerStatuses).not.toHaveBeenCalled()
  })
})

describe('environmentPath', () => {
  function expectNoDocker() {
    expect(mocks.manage.dockerStatuses).not.toHaveBeenCalled()
    expect(mocks.manage.inspectState).not.toHaveBeenCalled()
    expect(mocks.projectUrls).not.toHaveBeenCalled()
  }

  it('reads the path of an own worktree from its state', async () => {
    mocks.attached.find.mockResolvedValue(undefined)
    mocks.store.get.mockResolvedValue(environment('feature'))
    await expect(environmentPath('feature', cwd)).resolves.toBe('/repo/feature')
    expect(mocks.repositoryInfo).toHaveBeenCalledExactlyOnceWith(cwd)
    expect(mocks.storeDirectories).toEqual([gitCommonDir])
    expect(mocks.store.get).toHaveBeenCalledWith('feature')
    expectNoDocker()
  })

  it('reads the path of an attached worktree without looking at its host', async () => {
    mocks.attached.find.mockResolvedValue(attachedState('plugin'))
    await expect(environmentPath('plugin', cwd)).resolves.toBe('/plugin/plugin')
    expect(mocks.store.get).not.toHaveBeenCalled()
    expect(mocks.attachedHost).not.toHaveBeenCalled()
    expectNoDocker()
  })

  it('fails like the other commands for an unknown name', async () => {
    mocks.attached.find.mockResolvedValue(undefined)
    mocks.store.get.mockRejectedValue(new Error('No managed worktree named nope.'))
    await expect(environmentPath('nope', cwd)).rejects.toThrow('No managed worktree named nope.')
  })
})

describe('runningEnvironmentNames', () => {
  it('names the own and attached environments whose services run', async () => {
    mocks.store.list.mockResolvedValue([
      environment('running'),
      environment('stopped'),
    ])
    const hosted = attachedState('hosted')
    mocks.attached.list.mockResolvedValue([
      hosted,
      attachedState('orphan'),
    ])
    mocks.attachedHost.mockImplementation(async (state: AttachedState) => state === hosted
      ? environment('host')
      : undefined)
    const statuses: Record<string, string> = { 'wt-repo-running': 'running (2/2)', 'wt-repo-stopped': 'exited', 'wt-repo-host': 'running' }
    const dockerStatus = vi.fn((project: string) => statuses[project] ?? 'missing')
    mocks.manage.dockerStatuses.mockResolvedValue(dockerStatus)
    await expect(runningEnvironmentNames(cwd, 250)).resolves.toEqual(new Set(['running', 'hosted']))
    expect(mocks.manage.dockerStatuses).toHaveBeenCalledWith(cwd, 250)
    expect(dockerStatus).not.toHaveBeenCalledWith(undefined)
  })
})

describe('inspectEnvironment', () => {
  it('inspects an own environment directly', async () => {
    mocks.attached.find.mockResolvedValue(undefined)
    mocks.manage.inspectEnvironment.mockResolvedValue({ name: 'feature' })
    await expect(inspectEnvironment('feature', cwd)).resolves.toEqual({ name: 'feature' })
    expect(mocks.manage.inspectEnvironment).toHaveBeenCalledWith('feature', cwd)
  })

  it('reports an attached worktree with the details of its host environment', async () => {
    const state = attachedState('plugin')
    const host = environment('host', { path: '/host/worktree', status: 'resetting', error: 'host failed' })
    mocks.attached.find.mockResolvedValue(state)
    mocks.attachedHost.mockResolvedValue(host)
    mocks.manage.inspectState.mockResolvedValue({
      ...host,
      containers: [
        { name: 'db' },
      ],
    })
    expect(await inspectEnvironment('plugin', cwd)).toMatchObject({
      name: 'plugin',
      branch: 'plugin',
      path: '/plugin/plugin',
      projectName: 'wt-repo-host',
      containers: [
        { name: 'db' },
      ],
      status: 'resetting',
      error: 'host failed',
      host: hostLink('host-plugin', '/host/worktree'),
    })
    expect(mocks.manage.inspectState).toHaveBeenCalledWith(host, cwd)
  })

  it('reports an attached worktree whose host environment is gone', async () => {
    mocks.attached.find.mockResolvedValue(attachedState('plugin', { status: 'failed', error: 'setup failed' }))
    mocks.attachedHost.mockResolvedValue(undefined)
    expect(await inspectEnvironment('plugin', cwd)).toEqual({
      name: 'plugin',
      branch: 'plugin',
      path: '/plugin/plugin',
      projectName: '-',
      volumes: {},
      containers: [],
      status: 'failed',
      error: 'setup failed',
      host: hostLink('host-plugin', '-'),
    })
    expect(mocks.manage.inspectState).not.toHaveBeenCalled()
  })
})
