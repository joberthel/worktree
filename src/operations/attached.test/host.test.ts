import type { AttachedFixture } from './fixture.js'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttachedStore, StateStore } from '../../state/store.js'
import { createEnvironment } from '../commands.js'
import { createFixture, git, initRepository, removeFixture } from './fixture.js'

const mocks = vi.hoisted(() => ({
  discoverComposeSource: vi.fn(),
  resolveSourceVolumes: vi.fn(),
  cloneNamedVolumes: vi.fn(),
  runCompose: vi.fn(),
  docker: vi.fn(),
}))
vi.mock('../../docker/compose.js', async original => ({
  ...await original<typeof import('../../docker/compose.js')>(),
  ...mocks,
}))
vi.mock('../../docker/orbstack.js', async original => ({
  ...await original<typeof import('../../docker/orbstack.js')>(),
  orbstackNetwork: async () => undefined,
  projectUrls: async () => async () => undefined,
}))

let fixture: AttachedFixture
let base: string
let host: string
let plugin: string
let pluginWorktree: string

beforeEach(async () => {
  fixture = await createFixture(mocks)
  ;({ base, host, plugin, pluginWorktree } = fixture)
})

afterEach(async () => removeFixture(fixture))

const create = async () => createEnvironment('feat/x', {}, plugin)
const attachedState = async () => new AttachedStore(join(plugin, '.git')).find('feat/x')

describe('locating the host checkout', () => {
  it('refuses a host checkout that already has a directory at the attached path', async () => {
    await git(['add', '-f', 'plugins/demo'], host)
    await git(['commit', '-q', '-m', 'track plugin'], host)
    await expect(create()).rejects.toThrow(`The host worktree already contains ${pluginWorktree}. Remove it from the host repository or stop tracking it there.`)
    expect(await attachedState()).toMatchObject({ status: 'failed' })
  })

  it('reports why the attached path in the host checkout cannot be inspected', async () => {
    await writeFile(join(base, 'plugins-file'), 'not a directory\n')
    const blob = await git([
      'hash-object',
      '-w',
      join(base, 'plugins-file'),
    ], host)
    await git([
      'update-index',
      '--add',
      '--cacheinfo',
      `100644,${blob},plugins`,
    ], host)
    await git([
      'commit',
      '-q',
      '-m',
      'file where the plugins directory belongs',
    ], host)
    await expect(create()).rejects.toThrow('ENOTDIR')
    expect(await attachedState()).toMatchObject({ status: 'failed' })
  })

  it('names the host environment generically when the mount directory has no usable name', async () => {
    const unnamed = join(host, 'plugins', '@@')
    await mkdir(unnamed)
    await writeFile(join(unnamed, '.gitignore'), '.wt.yml\n')
    await initRepository(unnamed)
    await writeFile(join(unnamed, '.wt.yml'), 'host:\n  path: ../..\n')
    await expect(createEnvironment('feat/x', {}, unnamed)).resolves.toMatchObject({
      path: join(base, 'worktrees', 'attached--feat--x', 'plugins', '@@'),
    })
    expect(await new StateStore(join(host, '.git')).find('attached/feat/x')).toMatchObject({ status: 'ready' })
  })

  it('validates the host location and duplicate names', async () => {
    await writeFile(join(plugin, '.wt.yml'), 'host:\n  path: ..\n')
    await expect(create()).rejects.toThrow('host.path must point to the root of a Git checkout')
    await writeFile(join(plugin, '.wt.yml'), 'host:\n  path: ../../..\n')
    await expect(create()).rejects.toThrow('does not point to a Git checkout')
    await writeFile(join(plugin, '.wt.yml'), 'host:\n  path: .\n')
    await expect(create()).rejects.toThrow('must be inside its host checkout')
    await writeFile(join(plugin, '.wt.yml'), 'host:\n  path: ../..\n')
    await create()
    await expect(create()).rejects.toThrow('Worktree feat/x is already managed.')
  })

  it('rejects a host checkout that is attached itself', async () => {
    await writeFile(join(host, '.wt.yml'), 'host:\n  path: ..\n')
    await expect(create()).rejects.toThrow('nested hosts are not supported')
  })
})
