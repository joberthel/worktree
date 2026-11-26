import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StateStore } from '../state/store.js'
import { createEnvironment, validateCreateInput } from './create.js'

const mocks = vi.hoisted(() => ({
  git: vi.fn(),
  repositoryInfo: vi.fn(),
  refExists: vi.fn(),
  discoverComposeSource: vi.fn(),
  resolveSourceVolumes: vi.fn(),
  cloneNamedVolumes: vi.fn(),
  runCompose: vi.fn(),
}))
vi.mock('../git/repository.js', async importOriginal => ({
  ...await importOriginal<typeof import('../git/repository.js')>(),
  git: mocks.git,
  refExists: mocks.refExists,
  repositoryInfo: mocks.repositoryInfo,
}))
vi.mock('../docker/compose.js', async importOriginal => ({
  ...await importOriginal<typeof import('../docker/compose.js')>(),
  discoverComposeSource: mocks.discoverComposeSource,
  resolveSourceVolumes: mocks.resolveSourceVolumes,
  cloneNamedVolumes: mocks.cloneNamedVolumes,
  runCompose: mocks.runCompose,
}))

describe('createEnvironment', () => {
  let base: string
  let root: string
  let common: string
  let target: string
  let store: StateStore

  beforeEach(async () => {
    vi.resetAllMocks()
    base = await realpath(await mkdtemp(join(tmpdir(), 'wt-create-')))
    root = join(base, 'main')
    common = join(root, '.git')
    target = join(base, 'worktrees', 'topic')
    await mkdir(common, { recursive: true })
    mocks.repositoryInfo.mockResolvedValue({ root, gitCommonDir: common, repositoryRoot: root })
    mocks.discoverComposeSource.mockResolvedValue({
      files: [
        join(root, 'compose.yml'),
      ],
      project: 'source',
      workingDir: root,
    })
    mocks.resolveSourceVolumes.mockResolvedValue({})
    mocks.cloneNamedVolumes.mockResolvedValue({})
    mocks.git.mockResolvedValue('')
    store = new StateStore(common)
  })

  afterEach(async () => rm(base, { recursive: true, force: true }))

  it('rejects malformed names and conflicting ref options', () => {
    expect(() => validateCreateInput('feat/login', {})).not.toThrow()
    for (const name of [
      'bad name',
      'a//b',
      'a..b',
      'a.lock',
      'a.',
    ])
      expect(() => validateCreateInput(name, {})).toThrow()
    expect(() => validateCreateInput('topic', { branch: 'main', from: 'HEAD' })).toThrow('cannot be used together')
  })

  it('allows a target that is a prefix of an existing worktree', async () => {
    mocks.git.mockResolvedValueOnce(`worktree ${target}-longer\0`)
    await expect(createEnvironment('topic', {}, root)).resolves.toMatchObject({ path: target })
    expect(await store.get('topic')).toMatchObject({ status: 'ready', sourceProject: 'source' })
  })

  it('canonicalizes a symlinked target parent and preserves the original branch name', async () => {
    const destination = join(base, 'physical')
    await mkdir(destination)
    await symlink(destination, join(base, 'worktrees'))
    await expect(createEnvironment('feature/login', { from: 'HEAD~1' }, root)).resolves.toMatchObject({
      path: join(destination, 'feature--login'),
    })
    expect(await store.get('feature/login')).toMatchObject({ name: 'feature/login', branch: 'feature/login' })
  })

  it('refuses a symlinked target parent pointing into the Git directory', async () => {
    await symlink(common, join(base, 'worktrees'))
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow('inside a Git directory')
    expect(mocks.git).not.toHaveBeenCalled()
  })

  it('does not create a checkout when volume discovery fails', async () => {
    mocks.resolveSourceVolumes.mockRejectedValue(new Error('source data unavailable'))
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow('source data unavailable')
    expect(mocks.git).not.toHaveBeenCalledWith(expect.arrayContaining(['add']), root)
    expect(await store.list()).toEqual([])
  })

  it('records a registered checkout when a post-checkout hook makes Git report failure', async () => {
    mocks.git.mockResolvedValueOnce('').mockResolvedValueOnce('commit').mockRejectedValueOnce(new Error('hook exited')).mockResolvedValueOnce(`worktree ${target}\0`)
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow('Run wt reset topic')
    expect(await store.get('topic')).toMatchObject({ status: 'failed', error: 'hook exited' })
  })
})
