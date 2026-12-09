import type { StateStore } from '../../state/store.js'
import type { CreateFixture } from './fixture.js'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../../config/schema.js'
import { repositoryIdentifier } from '../../docker/compose.js'
import { createEnvironment, createManagedEnvironment } from '../create.js'
import { checkOutOnAdd, createFixture, managed, removeFixture } from './fixture.js'

const mocks = vi.hoisted(() => ({
  git: vi.fn(),
  repositoryInfo: vi.fn(),
  refExists: vi.fn(),
  resolveExistingBranch: vi.fn(),
  discoverComposeSource: vi.fn(),
  resolveSourceVolumes: vi.fn(),
  prepareVolumeCopy: vi.fn(),
  cloneNamedVolumes: vi.fn(),
  runCompose: vi.fn(),
}))
vi.mock('../../git/repository.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../git/repository.js')>(),
  git: mocks.git,
  refExists: mocks.refExists,
  repositoryInfo: mocks.repositoryInfo,
  resolveExistingBranch: mocks.resolveExistingBranch,
}))
vi.mock('../../docker/compose.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../docker/compose.js')>(),
  discoverComposeSource: mocks.discoverComposeSource,
  resolveSourceVolumes: mocks.resolveSourceVolumes,
  prepareVolumeCopy: mocks.prepareVolumeCopy,
  cloneNamedVolumes: mocks.cloneNamedVolumes,
  runCompose: mocks.runCompose,
}))

let fixture: CreateFixture
let base: string
let root: string
let common: string
let target: string
let store: StateStore

beforeEach(async () => {
  fixture = await createFixture(mocks)
  ;({ base, root, common, target, store } = fixture)
})

afterEach(async () => removeFixture(fixture))

describe('validating the target', () => {
  it('refuses a name without a usable resource name', async () => {
    const repository = { root, gitCommonDir: common, repositoryRoot: root }
    await expect(createManagedEnvironment('.', {}, repository, store, {
      config: parseConfig({}),
      configurationPath: null,
    })).rejects.toThrow('Worktree name must contain a letter, digit, or underscore.')
    expect(mocks.git).not.toHaveBeenCalled()
  })

  it('refuses a name that is already managed in another case', async () => {
    await store.save(managed(fixture, { name: 'Topic' }))
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow('Worktree topic is already managed.')
  })

  it('refuses a target or Compose project that belongs to a managed worktree', async () => {
    const projectName = `wt-${repositoryIdentifier(common, root)}-topic`
    await store.save(managed(fixture, { name: 'by-path', path: target }))
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow('Worktree topic collides with managed worktree by-path.')
    await store.remove('by-path')
    await store.save(managed(fixture, { name: 'by-project', path: base, projectName }))
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow('Worktree topic collides with managed worktree by-project.')
    expect(mocks.git).not.toHaveBeenCalled()
  })

  it('refuses a target inside a managed worktree', async () => {
    await store.save(managed(fixture, {
      name: 'outer',
      path: join(base, 'worktrees'),
    }))
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow('Target is inside managed worktree outer.')
  })

  it('refuses an existing target directory', async () => {
    await mkdir(target, { recursive: true })
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow(`Target already exists: ${target}`)
  })

  it('reports why the target cannot be inspected', async () => {
    await writeFile(join(base, 'worktrees'), '')
    await expect(createEnvironment('topic', {}, root)).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('reports why the worktree directory cannot be resolved', async () => {
    await writeFile(join(base, 'blocker'), '')
    await writeFile(join(root, '.wt.yml'), 'worktrees:\n  directory: ../blocker/worktrees\n')
    await expect(createEnvironment('topic', {}, root)).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('refuses a target that Git already lists as a worktree', async () => {
    mocks.git.mockResolvedValueOnce(`worktree ${root}\0worktree ${target}\0`)
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow(`A Git worktree already exists at ${target}.`)
    expect(await store.list()).toEqual([])
  })
})

describe('locking while creating', () => {
  it('holds the repository lock only while it adds the Git worktree', async () => {
    mocks.git.mockImplementation(async (args: string[]) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        await expect(store.lockRepository(0)).rejects.toMatchObject({ code: 'locked' })
        await mkdir(args.at(-2)!, { recursive: true })
      }
      return ''
    })
    mocks.cloneNamedVolumes.mockImplementation(async () => {
      await (await store.lockRepository(0))()
      await (await store.lockWorktree('other'))()
      await expect(store.lockWorktree('topic')).rejects.toMatchObject({ code: 'locked' })
      return {}
    })
    await createEnvironment('topic', {}, root)
    expect(mocks.cloneNamedVolumes).toHaveBeenCalledOnce()
    await (await store.lockWorktree('topic'))()
  })

  it('locks a managed source worktree for the whole setup', async () => {
    await store.save(managed(fixture, { name: 'parent', projectName: 'source' }))
    checkOutOnAdd(mocks)
    mocks.cloneNamedVolumes.mockImplementation(async () => {
      await expect(store.lockWorktree('parent')).rejects.toMatchObject({ code: 'locked' })
      return {}
    })
    await createEnvironment('topic', {}, root)
    expect(mocks.cloneNamedVolumes).toHaveBeenCalledOnce()
    await (await store.lockWorktree('parent'))()
  })

  it('refuses a worktree that another command holds without creating anything', async () => {
    const unlock = await store.lockWorktree('Topic')
    await expect(createEnvironment('topic', {}, root)).rejects.toMatchObject({ code: 'locked' })
    await unlock()
    expect(mocks.git).not.toHaveBeenCalled()
    expect(await store.list()).toEqual([])
  })
})
