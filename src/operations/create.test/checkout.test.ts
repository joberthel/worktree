import type { CreateFixture } from './fixture.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../../config/schema.js'
import { planCheckout, validateHookRevision } from '../create.js'
import { createFixture, removeFixture } from './fixture.js'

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
let root: string
let target: string

beforeEach(async () => {
  fixture = await createFixture(mocks)
  ;({ root, target } = fixture)
})

afterEach(async () => removeFixture(fixture))

describe('planning a branch checkout', () => {
  it('checks out an existing local branch without creating one', async () => {
    mocks.resolveExistingBranch.mockResolvedValue({ branch: 'feature' })
    const progress = vi.fn()
    const plan = await planCheckout('topic', { branch: 'feature' }, root, progress)
    expect(mocks.resolveExistingBranch).toHaveBeenCalledWith('feature', root)
    expect(mocks.refExists).not.toHaveBeenCalled()
    expect(progress).toHaveBeenCalledWith({ label: 'Resolving branch feature', status: 'completed' })
    expect(plan).toMatchObject({ branch: 'feature', revision: 'refs/heads/feature' })
    expect(plan.args(target)).toEqual([
      'worktree',
      'add',
      '--',
      target,
      'feature',
    ])
  })

  it('creates a local branch that tracks a remote branch', async () => {
    mocks.resolveExistingBranch.mockResolvedValue({ branch: 'feature', track: 'origin/feature' })
    const plan = await planCheckout('topic', { branch: 'origin/feature' }, root)
    expect(plan).toMatchObject({ branch: 'feature', revision: 'origin/feature' })
    expect(plan.args(target)).toEqual([
      'worktree',
      'add',
      '--track',
      '-b',
      'feature',
      '--',
      target,
      'origin/feature',
    ])
  })

  it('creates a branch named after the worktree from the requested start point', async () => {
    mocks.refExists.mockResolvedValue(false)
    mocks.git.mockResolvedValue('abc123')
    const plan = await planCheckout('topic', { from: 'main' }, root)
    expect(mocks.refExists).toHaveBeenCalledWith('refs/heads/topic', root)
    expect(mocks.git).toHaveBeenCalledWith([
      'rev-parse',
      '--verify',
      '--end-of-options',
      'main^{commit}',
    ], root)
    expect(plan).toMatchObject({ branch: 'topic', revision: 'abc123' })
    expect(plan.args(target)).toEqual([
      'worktree',
      'add',
      '-b',
      'topic',
      '--',
      target,
      'abc123',
    ])
  })

  it('refuses to create a branch that already exists', async () => {
    mocks.refExists.mockResolvedValue(true)
    await expect(planCheckout('topic', {}, root)).rejects.toThrow('Branch topic already exists; use --branch topic.')
    expect(mocks.git).not.toHaveBeenCalled()
  })
})

describe('planning a detached checkout', () => {
  it('checks out HEAD detached without a branch', async () => {
    mocks.git.mockResolvedValue('abc123')
    const plan = await planCheckout('topic', { detach: true }, root)
    expect(mocks.git).toHaveBeenCalledWith([
      'rev-parse',
      '--verify',
      '--end-of-options',
      'HEAD^{commit}',
    ], root)
    expect(plan).toMatchObject({ branch: '', revision: 'abc123' })
    expect(plan.args(target)).toEqual([
      'worktree',
      'add',
      '--detach',
      '--',
      target,
      'abc123',
    ])
  })
})

describe('validateHookRevision', () => {
  it('checks executable hooks in the revision unless they are copied', async () => {
    mocks.git.mockResolvedValue('')
    await validateHookRevision(parseConfig({
      copy: ['local'],
      hooks: {
        worktree: { before_create: 'scripts/setup.sh', after_create: 'local/after.sh' },
      },
    }), root, 'abc123')
    expect(mocks.git.mock.calls).toEqual([
      [
        ['cat-file', '-e', 'abc123:scripts/setup.sh'],
        root,
      ],
    ])
    await validateHookRevision(parseConfig({
      copy: ['scripts/setup.sh'],
      hooks: {
        worktree: {
          before_create: 'scripts/setup.sh',
          after_create: { script: 'true' },
        },
      },
    }), root, 'abc123')
    expect(mocks.git).toHaveBeenCalledTimes(1)
  })

  it('explains a hook script that is missing in the revision', async () => {
    const missing = new Error('fatal: path does not exist')
    mocks.git.mockRejectedValue(missing)
    const config = parseConfig({
      hooks: {
        worktree: { after_create: 'scripts/after.sh' },
      },
    })
    await expect(validateHookRevision(config, root, 'abc123')).rejects.toMatchObject({
      message: 'hooks.worktree.after_create: scripts/after.sh is missing in the selected Git revision. Commit the executable script or include it in copy.',
      cause: missing,
    })
  })
})
