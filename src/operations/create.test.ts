import type { EnvironmentState } from '../state/store.js'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../config/schema.js'
import { repositoryIdentifier } from '../docker/compose.js'
import { StateStore } from '../state/store.js'
import { createEnvironment, createManagedEnvironment, planCheckout, validateCreateInput, validateHookRevision } from './create.js'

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
vi.mock('../git/repository.js', async importOriginal => ({
  ...await importOriginal<typeof import('../git/repository.js')>(),
  git: mocks.git,
  refExists: mocks.refExists,
  repositoryInfo: mocks.repositoryInfo,
  resolveExistingBranch: mocks.resolveExistingBranch,
}))
vi.mock('../docker/compose.js', async importOriginal => ({
  ...await importOriginal<typeof import('../docker/compose.js')>(),
  discoverComposeSource: mocks.discoverComposeSource,
  resolveSourceVolumes: mocks.resolveSourceVolumes,
  prepareVolumeCopy: mocks.prepareVolumeCopy,
  cloneNamedVolumes: mocks.cloneNamedVolumes,
  runCompose: mocks.runCompose,
}))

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

/** Answers `git worktree add` by creating the target directory, like Git does. */
function checkOutOnAdd() {
  mocks.git.mockImplementation(async (args: string[]) => {
    if (args[0] === 'worktree' && args[1] === 'add')
      await mkdir(args.at(-2)!, { recursive: true })
    return ''
  })
}

function managed(state: Partial<EnvironmentState>): EnvironmentState {
  return {
    schemaVersion: 1,
    repositoryId: 'other',
    name: 'other',
    path: join(base, 'elsewhere'),
    branch: 'other',
    sourceWorktreePath: root,
    sourceProject: 'source',
    composeFiles: [],
    overridePath: join(common, 'wt', 'other.compose.yml'),
    projectName: 'wt-other',
    volumes: {},
    status: 'ready',
    ...state,
  }
}

describe('createEnvironment', () => {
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
    await store.save(managed({ name: 'topic-longer', path: `${target}-longer`, projectName: 'wt-topic-longer' }))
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

  it('reports the original error and records nothing when Git did not register the checkout', async () => {
    mocks.git.mockResolvedValueOnce('').mockResolvedValueOnce('commit').mockRejectedValueOnce(new Error('disk full')).mockRejectedValueOnce(new Error('git unavailable'))
    const error = await createEnvironment('topic', {}, root).catch((error: unknown) => error as Error)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe('disk full')
    expect(await store.list()).toEqual([])
  })
})

describe('setting up a new environment', () => {
  it('copies configured paths into the new worktree', async () => {
    await writeFile(join(root, '.wt.yml'), 'copy:\n  - local.env\n')
    await writeFile(join(root, 'local.env'), 'secret\n')
    checkOutOnAdd()
    const progress = vi.fn()
    await createEnvironment('topic', {}, root, progress)
    expect(await readFile(join(target, 'local.env'), 'utf8')).toBe('secret\n')
    expect(progress).toHaveBeenCalledWith({ label: 'Copying configured files', status: 'completed' })
  })

  it('refuses a missing copy path before creating anything', async () => {
    await writeFile(join(root, '.wt.yml'), 'copy:\n  - local.env\n')
    await expect(createEnvironment('topic', {}, root)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(mocks.git).not.toHaveBeenCalledWith(expect.arrayContaining(['add']), root)
    expect(await store.list()).toEqual([])
  })

  it('clones named volumes and records each clone as soon as it exists', async () => {
    mocks.resolveSourceVolumes.mockResolvedValue({ db: 'source_db' })
    mocks.prepareVolumeCopy.mockResolvedValue('copy-image')
    let recorded: EnvironmentState | undefined
    mocks.cloneNamedVolumes.mockImplementation(async (_sources, _owner, _cwd, _image, onVolume: (volume: string, volumes: Record<string, string>) => Promise<void>) => {
      await onVolume('wt-db', { db: 'wt-db' })
      recorded = await store.get('topic')
      return { db: 'wt-db' }
    })
    const progress = vi.fn()
    await createEnvironment('topic', {}, root, progress)
    expect(mocks.prepareVolumeCopy).toHaveBeenCalledWith(root)
    expect(mocks.cloneNamedVolumes).toHaveBeenCalledWith({ db: 'source_db' }, expect.objectContaining({ name: 'topic' }), root, { image: 'copy-image', pauseSource: false }, expect.any(Function))
    expect(progress).toHaveBeenCalledWith({ label: 'Cloning named Docker volumes (live writes may cause inconsistent data)', status: 'completed' })
    expect(recorded).toMatchObject({
      status: 'creating',
      volumes: { db: 'wt-db' },
    })
    const state = await store.get('topic')
    expect(state).toMatchObject({
      status: 'ready',
      volumes: { db: 'wt-db' },
    })
    expect(await readFile(state.overridePath, 'utf8')).toContain('name: "wt-db"')
  })

  it('pauses the source containers while it clones volumes when the configuration asks for it', async () => {
    await writeFile(join(root, '.wt.yml'), 'volumes:\n  pause_source: true\n')
    mocks.resolveSourceVolumes.mockResolvedValue({ db: 'source_db' })
    mocks.prepareVolumeCopy.mockResolvedValue('copy-image')
    const progress = vi.fn()
    await createEnvironment('topic', {}, root, progress)
    expect(mocks.cloneNamedVolumes).toHaveBeenCalledWith({ db: 'source_db' }, expect.objectContaining({ name: 'topic' }), root, { image: 'copy-image', pauseSource: true }, expect.any(Function))
    expect(progress).toHaveBeenCalledWith({ label: 'Cloning named Docker volumes (source containers paused)', status: 'completed' })
  })

  it('passes the source override to the started environment', async () => {
    const override = join(root, 'compose.override.yml')
    mocks.discoverComposeSource.mockResolvedValue({
      files: [
        join(root, 'compose.yml'),
      ],
      project: 'source',
      workingDir: root,
      sourceOverride: override,
    })
    await createEnvironment('topic', {}, root)
    expect(mocks.runCompose).toHaveBeenCalledWith(expect.objectContaining({
      sourceComposeFiles: [
        join(root, 'compose.yml'),
        override,
      ],
    }), expect.any(Array), ['up', '-d'], expect.anything())
  })
})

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
    await store.save(managed({ name: 'Topic' }))
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow('Worktree topic is already managed.')
  })

  it('refuses a target or Compose project that belongs to a managed worktree', async () => {
    const projectName = `wt-${repositoryIdentifier(common, root)}-topic`
    await store.save(managed({ name: 'by-path', path: target }))
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow('Worktree topic collides with managed worktree by-path.')
    await store.remove('by-path')
    await store.save(managed({ name: 'by-project', path: base, projectName }))
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow('Worktree topic collides with managed worktree by-project.')
    expect(mocks.git).not.toHaveBeenCalled()
  })

  it('refuses a target inside a managed worktree', async () => {
    await store.save(managed({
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
    await store.save(managed({ name: 'parent', projectName: 'source' }))
    checkOutOnAdd()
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
