import type { ManageFixture } from './fixture.js'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dockerStatuses, inspectEnvironment, listEnvironments, parseContainers, resolveEnvironmentName } from '../manage.js'
import { createFixture, removeFixture } from './fixture.js'

const mocks = vi.hoisted(() => ({
  git: vi.fn(),
  repositoryInfo: vi.fn(),
  docker: vi.fn(),
  cloneNamedVolumes: vi.fn(),
  resolveSourceVolumes: vi.fn(),
  prepareVolumeCopy: vi.fn(),
  runCompose: vi.fn(),
  orbstackNetwork: vi.fn(),
}))
vi.mock('../../git/repository.js', async original => ({
  ...await original<typeof import('../../git/repository.js')>(),
  git: mocks.git,
  repositoryInfo: mocks.repositoryInfo,
}))
vi.mock('../../docker/compose.js', async original => ({
  ...await original<typeof import('../../docker/compose.js')>(),
  docker: mocks.docker,
  cloneNamedVolumes: mocks.cloneNamedVolumes,
  resolveSourceVolumes: mocks.resolveSourceVolumes,
  prepareVolumeCopy: mocks.prepareVolumeCopy,
  runCompose: mocks.runCompose,
}))

vi.mock('../../docker/orbstack.js', async original => ({
  ...await original<typeof import('../../docker/orbstack.js')>(),
  orbstackNetwork: mocks.orbstackNetwork,
}))

let fixture: ManageFixture

beforeEach(async () => {
  fixture = await createFixture(mocks)
  mocks.orbstackNetwork.mockResolvedValue(undefined)
})

afterEach(async () => {
  await removeFixture(fixture)
})

describe('listing managed worktrees', () => {
  it('propagates Docker status failures and reports successful one-shot services', async () => {
    const { source, state } = fixture
    mocks.docker.mockResolvedValueOnce(`${state.projectName}\trunning\tUp 1 second\n${state.projectName}\texited\tExited (0) 1 minute ago`)
    expect(await listEnvironments(source)).toEqual([
      expect.objectContaining({ dockerStatus: 'running (1 exited)' }),
    ])
    mocks.docker.mockRejectedValueOnce(new Error('daemon unavailable'))
    await expect(listEnvironments(source)).rejects.toThrow('daemon unavailable')
    mocks.docker.mockResolvedValueOnce('p-web-1\tweb\t\t\trunning\tUp 1 second\np-db-1\tdb\t\t\trunning\tUp 2 seconds (healthy)\nloose\t\t\t\texited\tExited (1) 1 minute ago')
    expect(await inspectEnvironment('feature', source)).toMatchObject({
      containers: [
        {
          name: 'p-db-1',
          service: 'db',
          state: 'running',
          status: 'Up 2 seconds (healthy)',
        },
        {
          name: 'loose',
          service: 'loose',
          state: 'exited',
          status: 'Exited (1) 1 minute ago',
        },
        {
          name: 'p-web-1',
          service: 'web',
          state: 'running',
          status: 'Up 1 second',
        },
      ],
    })
  })

  it('adds OrbStack addresses to the containers when Docker runs on OrbStack', async () => {
    const { source, state } = fixture
    mocks.orbstackNetwork.mockResolvedValueOnce({ scheme: 'https' })
    mocks.docker.mockResolvedValueOnce([
      'p-web-1\tweb\tshop.orb.local, *.shop.orb.local\t0.0.0.0:55000->80/tcp\trunning\tUp 1 second',
      'p-db-1\tdb\t\t\trunning\tUp 1 second',
    ].join('\n'))
    const { containers } = await inspectEnvironment('feature', source)
    expect(mocks.docker).toHaveBeenCalledWith(expect.arrayContaining([`label=com.docker.compose.project=${state.projectName}`]), source)
    expect(containers.map(({ service, domains, address }) => ({ service, domains, address }))).toEqual([
      {
        service: 'db',
        domains: [],
        address: { hostname: `db.${state.projectName}.orb.local`, urls: [] },
      },
      {
        service: 'web',
        domains: ['shop.orb.local'],
        address: {
          hostname: `web.${state.projectName}.orb.local`,
          urls: ['https://shop.orb.local'],
        },
      },
    ])
  })

  it('lists nothing without asking Docker when no worktree is managed', async () => {
    const { source, store } = fixture
    await store.remove('feature')
    expect(await listEnvironments(source)).toEqual([])
    expect(mocks.docker).not.toHaveBeenCalled()
  })

  it('uses a given Docker status lookup instead of asking Docker', async () => {
    const { source, state } = fixture
    expect(await listEnvironments(source, project => `given for ${project}`)).toEqual([
      { ...state, dockerStatus: `given for ${state.projectName}` },
    ])
    expect(mocks.docker).not.toHaveBeenCalled()
  })

  it('summarises the containers of each Compose project', async () => {
    mocks.docker.mockResolvedValueOnce([
      'up\trunning\tUp 1 second',
      'done\texited\tExited (0) 1 minute ago',
      'done\texited\tExited (0) 2 minutes ago',
      'crashed\texited\tExited (1) 1 minute ago',
      'crashed\texited\tExited (0) 1 minute ago',
      'fresh\tcreated\tCreated',
    ].join('\n'))
    const status = await dockerStatuses('/repo', 500)
    expect(mocks.docker).toHaveBeenCalledWith(expect.arrayContaining(['ps', '-a']), '/repo', { timeout: 500 })
    expect(status('up')).toBe('running')
    expect(status('done')).toBe('finished')
    expect(status('crashed')).toBe('stopped')
    expect(status('fresh')).toBe('stopped')
    expect(status('unknown')).toBe('missing')
  })
})

describe('parsing containers', () => {
  it('fills in missing container fields and orders containers of one service by name', () => {
    expect(parseContainers('p-web-2\tweb\tweb.orb.local\t0.0.0.0:55000->80/tcp, [::]:55000->80/tcp\trunning\tUp 1 second\nbare\np-web-1\tweb\t\t\texited\tExited (0)\tlong ago\n')).toEqual([
      {
        name: 'bare',
        service: 'bare',
        state: '',
        status: '',
        domains: [],
        ports: [],
      },
      {
        name: 'p-web-1',
        service: 'web',
        state: 'exited',
        status: 'Exited (0)\tlong ago',
        domains: [],
        ports: [],
      },
      {
        name: 'p-web-2',
        service: 'web',
        state: 'running',
        status: 'Up 1 second',
        domains: ['web.orb.local'],
        ports: [
          {
            hostIp: '0.0.0.0',
            hostPort: 55000,
            containerPort: 80,
            protocol: 'tcp',
          },
        ],
      },
    ])
  })
})

describe('detecting the current worktree', () => {
  it('detects the current checkout', async () => {
    const { common, source, state } = fixture
    expect(await resolveEnvironmentName('feature', source)).toBe('feature')
    expect(mocks.repositoryInfo).not.toHaveBeenCalled()
    await expect(resolveEnvironmentName(undefined, source)).rejects.toThrow('not inside a managed worktree')
    mocks.repositoryInfo.mockResolvedValueOnce({
      root: state.path,
      gitCommonDir: common,
    })
    await expect(resolveEnvironmentName(undefined, state.path)).resolves.toBe('feature')
  })

  it('skips worktrees whose directory is gone while detecting the current checkout', async () => {
    const { base, common, state, store } = fixture
    await store.save({
      ...state,
      name: 'archived',
      path: join(base, 'archived'),
    })
    mocks.repositoryInfo.mockResolvedValueOnce({
      root: state.path,
      gitCommonDir: common,
    })
    await expect(resolveEnvironmentName(undefined, state.path)).resolves.toBe('feature')
  })
})
