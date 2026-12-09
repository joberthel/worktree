import type { EnvironmentState, StateStore } from '../../state/store.js'
import type { CreateFixture } from './fixture.js'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEnvironment, validateCreateInput } from '../create.js'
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
    await store.save(managed(fixture, { name: 'topic-longer', path: `${target}-longer`, projectName: 'wt-topic-longer' }))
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
    let added = false
    mocks.git.mockImplementation(async (args: string[]) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        added = true
        throw new Error('hook exited')
      }
      return args[0] === 'worktree' && added
        ? `worktree ${target}\0`
        : ''
    })
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow('Run wt reset topic')
    expect(await store.get('topic')).toMatchObject({ status: 'failed', error: 'hook exited' })
  })

  it('reports the original error and records nothing when Git did not register the checkout', async () => {
    let added = false
    mocks.git.mockImplementation(async (args: string[]) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        added = true
        throw new Error('disk full')
      }
      if (added)
        throw new Error('git unavailable')
      return ''
    })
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
    checkOutOnAdd(mocks)
    const progress = vi.fn()
    await createEnvironment('topic', {}, root, progress)
    expect(await readFile(join(target, 'local.env'), 'utf8')).toBe('secret\n')
    expect(progress).toHaveBeenCalledWith({ label: 'Copying configured files', status: 'completed' })
  })

  it('runs the source before hook before it creates the worktree, copies files, or clones volumes', async () => {
    await writeFile(join(root, '.wt.yml'), [
      'copy:',
      '  - local.env',
      '  - generated',
      'hooks:',
      '  source:',
      '    before_create:',
      '      script: |',
      '        set -eu',
      '        test ! -e "$WORKTREE_PATH"',
      '        printf fresh > local.env',
      '        mkdir generated && printf dump > generated/db.sql',
      '        printf "%s|%s" "$WORKTREE_BRANCH" "$WORKTREE_COMPOSE_FILE" > hook.env',
      '',
    ].join('\n'))
    await writeFile(join(root, 'local.env'), 'stale\n')
    mocks.resolveSourceVolumes.mockResolvedValue({ db: 'source_db' })
    checkOutOnAdd(mocks)
    const progress = vi.fn()
    await createEnvironment('topic', {}, root, progress)
    expect(await readFile(join(target, 'local.env'), 'utf8')).toBe('fresh')
    expect(await readFile(join(target, 'generated', 'db.sql'), 'utf8')).toBe('dump')
    expect(await readFile(join(root, 'hook.env'), 'utf8')).toBe(`topic|${join(target, 'compose.yml')}:${join(common, 'wt', 'topic.compose.yml')}`)
    const started = progress.mock.calls.map(([event]) => event).filter(event => event.status === 'started').map(event => event.label as string)
    expect(started.indexOf('Running source.before_create hook (inline script)')).toBeLessThan(started.indexOf('Creating Git worktree topic'))
    expect(started.indexOf('Creating Git worktree topic')).toBeLessThan(started.indexOf('Copying configured files'))
    expect(mocks.cloneNamedVolumes).toHaveBeenCalledOnce()
  })

  it('points the source before hook at Compose files that the worktree will have', async () => {
    await writeFile(join(root, '.wt.yml'), 'hooks:\n  source:\n    before_create:\n      script: printf "%s" "$WORKTREE_COMPOSE_FILE" > hook.env\n')
    mocks.git.mockImplementation(async (args: string[]) => {
      if (args[0] === 'cat-file')
        throw new Error('missing')
      return ''
    })
    await createEnvironment('topic', {}, root)
    expect(await readFile(join(root, 'hook.env'), 'utf8')).toBe(`${join(root, 'compose.yml')}:${join(common, 'wt', 'topic.compose.yml')}`)
  })

  it('creates nothing when the source before hook fails', async () => {
    await writeFile(join(root, '.wt.yml'), 'hooks:\n  source:\n    before_create:\n      script: exit 3\n')
    await expect(createEnvironment('topic', {}, root)).rejects.toThrow()
    expect(mocks.git).not.toHaveBeenCalledWith(expect.arrayContaining(['add']), root)
    expect(mocks.cloneNamedVolumes).not.toHaveBeenCalled()
    expect(await store.list()).toEqual([])
  })

  it('starts the worktree from the revision the source before hook left behind', async () => {
    await writeFile(join(root, '.wt.yml'), 'hooks:\n  source:\n    before_create:\n      script: "true"\n')
    let head = 'old'
    mocks.git.mockImplementation(async (args: string[]) => {
      if (args[0] === 'rev-parse')
        return head
      return ''
    })
    const progress = vi.fn((event: { label: string, status: string }) => {
      if (event.label.startsWith('Running source.before_create') && event.status === 'completed')
        head = 'new'
    })
    await createEnvironment('topic', {}, root, progress)
    expect(mocks.git).toHaveBeenCalledWith([
      'worktree',
      'add',
      '-b',
      'topic',
      '--',
      target,
      'new',
    ], root)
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
