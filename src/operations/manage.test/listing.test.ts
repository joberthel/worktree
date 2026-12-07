import type { ManageFixture } from './fixture.js'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttachedStore } from '../../state/store.js'
import { checkNotHosting, dockerStatuses, inspectEnvironment, listEnvironments, resolveEnvironmentName } from '../manage.js'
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

/**
 * A row of the `docker ps` that inspects an environment, for a container
 * without Compose files, so the services keep their alphabetical order.
 */
function container(name: string, labels: { service?: string, number?: string, domains?: string, ports?: string, state?: string, status?: string } = {}) {
  const { service = '', number = '', domains = '', ports = '', state = 'running', status = 'Up 1 second' } = labels
  return [
    name,
    service,
    number,
    'False',
    '',
    '',
    domains,
    ports,
    state,
    status,
  ].join('\t')
}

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
    mocks.docker.mockResolvedValueOnce([
      container('p-web-1', { service: 'web', number: '1' }),
      container('p-db-1', { service: 'db', number: '1', status: 'Up 2 seconds (healthy)' }),
      container('loose', { state: 'exited', status: 'Exited (1) 1 minute ago' }),
    ].join('\n'))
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
      container('p-web-1', { service: 'web', domains: 'shop.orb.local, *.shop.orb.local', ports: '0.0.0.0:55000->80/tcp' }),
      container('p-db-1', { service: 'db' }),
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

  it('reports the nested worktree that an environment hosts while its state exists', async () => {
    const { base, source, state, store } = fixture
    const plugin = join(base, 'plugin')
    const attachment = {
      gitCommonDir: join(plugin, '.git'),
      name: 'topic',
      path: join(state.path, 'plugin'),
    }
    await store.save({ ...state, attachment })
    const nested = {
      repository: plugin,
      gitCommonDir: attachment.gitCommonDir,
      name: 'topic',
      path: attachment.path,
    }
    const attached = new AttachedStore(attachment.gitCommonDir)
    await attached.save({
      schemaVersion: 1,
      name: 'topic',
      path: attachment.path,
      branch: 'topic',
      sourceWorktreePath: plugin,
      configurationPath: null,
      mountPath: 'plugin',
      host: {
        gitCommonDir: join(source, '.git'),
        repositoryRoot: source,
        name: 'feature',
      },
      status: 'creating',
    })
    expect(await listEnvironments(source, () => 'running')).toEqual([
      expect.objectContaining({ name: 'feature', nested }),
    ])
    expect(await inspectEnvironment('feature', source)).toMatchObject({ name: 'feature', nested })
    await attached.remove('topic')
    expect((await listEnvironments(source, () => 'running'))[0].nested).toBeUndefined()
    expect((await inspectEnvironment('feature', source)).nested).toBeUndefined()
  })

  it('leaves out a nested worktree whose state cannot be read, but still refuses to remove its host', async () => {
    const { base, source, state, store } = fixture
    const attachment = {
      gitCommonDir: join(base, 'plugin', '.git'),
      name: 'topic',
      path: join(state.path, 'plugin'),
    }
    await store.save({ ...state, attachment })
    const attached = new AttachedStore(attachment.gitCommonDir)
    await mkdir(attached.directory, { recursive: true })
    await writeFile(join(attached.directory, 'topic.json'), '{ not json')
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    expect(await listEnvironments(source, () => 'running')).toEqual([
      expect.objectContaining({ name: 'feature', nested: undefined }),
    ])
    expect((await inspectEnvironment('feature', source)).nested).toBeUndefined()
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(`Skipping the nested worktree of feature: Invalid attached worktree state in ${join(attached.directory, 'topic.json')}`))
    await expect(checkNotHosting({ ...state, attachment }, 'rm')).rejects.toThrow('Invalid attached worktree state')
  })

  it('reports no nested worktree once the nested repository is gone', async () => {
    const { base, source, state, store } = fixture
    await store.save({
      ...state,
      attachment: {
        gitCommonDir: join(base, 'deleted', '.git'),
        name: 'topic',
        path: join(state.path, 'deleted'),
      },
    })
    const stderr = vi.spyOn(process.stderr, 'write')
    expect((await listEnvironments(source, () => 'running'))[0].nested).toBeUndefined()
    expect((await inspectEnvironment('feature', source)).nested).toBeUndefined()
    expect(stderr).not.toHaveBeenCalled()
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
