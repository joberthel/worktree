import type { ConfirmationRequest } from '../confirmation.js'
import type { ManageFixture } from './fixture.js'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configSchema } from '../../config/schema.js'
import { AttachedStore } from '../../state/store.js'
import { removeEnvironment, resetEnvironment, resetLocked } from '../manage.js'
import { createFixture, removeFixture, withTTY } from './fixture.js'

const mocks = vi.hoisted(() => ({
  git: vi.fn(),
  repositoryInfo: vi.fn(),
  docker: vi.fn(),
  cloneNamedVolumes: vi.fn(),
  resolveSourceVolumes: vi.fn(),
  prepareVolumeCopy: vi.fn(),
  runCompose: vi.fn(),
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

async function writeScript(path: string, line: string) {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, `#!/bin/sh\n${line}\n`)
  await chmod(path, 0o755)
}

let fixture: ManageFixture

beforeEach(async () => {
  fixture = await createFixture(mocks)
})

afterEach(async () => {
  await removeFixture(fixture)
})

describe('swapping volumes', () => {
  it('preflights nested source volumes and swaps only after cloning succeeds', async () => {
    const { source, state, store } = fixture
    await store.save({
      ...state,
      name: 'parent',
      projectName: 'parent',
      path: source,
      volumes: { db: 'parent-clone' },
    })
    await expect(resetEnvironment('feature', source, true)).resolves.toBe(true)
    expect(mocks.resolveSourceVolumes).toHaveBeenCalledWith('parent', source, state.composeFiles, { db: 'parent-clone' }, { db: 'old' })
    expect(await store.get('feature')).toMatchObject({
      volumes: { db: 'fresh' },
      status: 'ready',
    })
    expect(await readFile(state.overridePath, 'utf8')).toContain('name: "fresh"')
    expect(mocks.cloneNamedVolumes.mock.invocationCallOrder[0]).toBeLessThan(mocks.docker.mock.invocationCallOrder[0])
    expect(mocks.docker).toHaveBeenCalledWith(['volume', 'rm', 'old'], source)
  })

  it('keeps the target untouched when a required source volume is missing', async () => {
    const { source, state, store } = fixture
    mocks.resolveSourceVolumes.mockRejectedValueOnce(new Error('source db missing'))
    await expect(resetEnvironment('feature', source, true)).rejects.toThrow('source db missing')
    expect(await store.get('feature')).toEqual(state)
    expect(mocks.cloneNamedVolumes).not.toHaveBeenCalled()
    expect(mocks.docker).not.toHaveBeenCalled()
  })

  it('keeps active and staged volumes tracked when cloning fails', async () => {
    const { source, store } = fixture
    mocks.cloneNamedVolumes.mockImplementationOnce(async (_sources, _owner, _cwd, _image, record) => {
      await record('incomplete', { db: 'incomplete' })
      throw new Error('copy failed')
    })
    await expect(resetEnvironment('feature', source, true)).rejects.toThrow('copy failed')
    expect(await store.get('feature')).toMatchObject({
      volumes: { db: 'old' },
      retiredVolumes: ['incomplete'],
      status: 'failed',
      error: 'copy failed',
    })
    expect(mocks.docker).not.toHaveBeenCalled()
  })

  it('remembers newly mapped and retired volumes if startup fails after cloning', async () => {
    const { source, state, store } = fixture
    mocks.runCompose.mockRejectedValueOnce(new Error('startup failed'))
    await expect(resetEnvironment('feature', source, true)).rejects.toThrow('startup failed')
    expect(await store.get('feature')).toMatchObject({
      volumes: { db: 'fresh' },
      retiredVolumes: ['old'],
      status: 'failed',
      error: 'startup failed',
    })
    expect(mocks.docker).not.toHaveBeenCalledWith(['volume', 'rm', 'old'], source)
    await rm(state.path, { recursive: true })
    await expect(removeEnvironment('feature', source, true)).resolves.toBe(true)
    expect(mocks.docker).toHaveBeenCalledWith(['volume', 'rm', 'old'], source)
    expect(mocks.docker).toHaveBeenCalledWith(['volume', 'rm', 'fresh'], source)
  })

  it('skips preparing a copy image when the environment has no volumes to clone', async () => {
    const { source, store } = fixture
    mocks.resolveSourceVolumes.mockResolvedValueOnce({})
    mocks.cloneNamedVolumes.mockResolvedValueOnce({})
    await expect(resetEnvironment('feature', source, true)).resolves.toBe(true)
    expect(mocks.prepareVolumeCopy).not.toHaveBeenCalled()
    expect(mocks.cloneNamedVolumes).toHaveBeenCalledWith({}, expect.anything(), source, { image: '', pauseSource: false }, expect.any(Function))
    expect(await store.get('feature')).toMatchObject({ volumes: {}, status: 'ready' })
  })

  it('pauses the source containers while it clones volumes when the configuration asks for it', async () => {
    const { source } = fixture
    await writeFile(join(source, '.wt.yml'), 'volumes:\n  pause_source: true\n')
    const progress = vi.fn()
    await expect(resetEnvironment('feature', source, true, undefined, progress)).resolves.toBe(true)
    expect(mocks.cloneNamedVolumes).toHaveBeenCalledWith({ db: 'source-volume' }, expect.anything(), source, { image: 'image', pauseSource: true }, expect.any(Function))
    expect(progress).toHaveBeenCalledWith({ label: 'Cloning fresh Docker volumes (source containers paused)', status: 'completed' })
  })
})

describe('locking while resetting', () => {
  it('locks the worktree and its managed source but not the repository', async () => {
    const { source, state, store } = fixture
    await store.save({
      ...state,
      name: 'parent',
      projectName: 'parent',
      path: source,
    })
    mocks.cloneNamedVolumes.mockImplementation(async () => {
      await expect(store.lockWorktree('feature')).rejects.toMatchObject({ code: 'locked' })
      await expect(store.lockWorktree('parent')).rejects.toMatchObject({ code: 'locked' })
      await (await store.lockRepository(0))()
      return { db: 'fresh' }
    })
    await expect(resetEnvironment('feature', source, true)).resolves.toBe(true)
    await (await store.lockWorktree('parent'))()
  })

  it('refuses while the source worktree is busy', async () => {
    const { source, state, store } = fixture
    await store.save({
      ...state,
      name: 'parent',
      projectName: 'parent',
      path: source,
    })
    const unlock = await store.lockWorktree('parent')
    await expect(resetEnvironment('feature', source, true)).rejects.toThrow('Worktree parent is busy')
    await unlock()
    expect(mocks.cloneNamedVolumes).not.toHaveBeenCalled()
    await (await store.lockWorktree('feature'))()
  })
})

describe('refreshing configured files and hooks', () => {
  it('describes the replaced paths and recreated volumes and resets once confirmed', async () => {
    const { source, state, store } = fixture
    await store.save({ ...state, volumes: {} })
    await writeFile(join(source, '.wt.yml'), 'copy:\n  - .env\n')
    await writeFile(join(source, '.env'), 'SECRET=fresh\n')
    await writeFile(join(state.path, '.env'), 'SECRET=stale\n')
    mocks.resolveSourceVolumes.mockResolvedValueOnce({})
    mocks.cloneNamedVolumes.mockResolvedValueOnce({})
    const confirm = vi.fn(async (_request: ConfirmationRequest) => true)
    await withTTY(true, async () => {
      await expect(resetEnvironment('feature', source, false, confirm)).resolves.toBe(true)
    })
    expect(confirm).toHaveBeenCalledWith({
      title: 'Reset worktree feature?',
      details: [
        { label: 'Directory', value: state.path },
        { label: 'Replaced paths', value: '.env' },
        { label: 'Recreated volumes', value: 'none' },
      ],
      note: `These paths and volumes are overwritten with fresh copies from ${source}. Other files in the worktree are left alone.`,
      action: 'Reset',
    })
    expect(await readFile(join(state.path, '.env'), 'utf8')).toBe('SECRET=fresh\n')
    expect(await store.get('feature')).toMatchObject({ status: 'ready' })
  })

  it('uses the saved configuration file and checks copied hooks in the source checkout', async () => {
    const { base, source, state, store } = fixture
    const configuration = join(base, 'shared.wt.yml')
    await writeFile(configuration, [
      'copy:',
      '  - setup.sh',
      'hooks:',
      '  worktree:',
      '    before_create: setup.sh',
      '    after_create: bin/after.sh',
    ].join('\n'))
    await writeScript(join(source, 'setup.sh'), 'echo setup >> hooks.log')
    await writeScript(join(state.path, 'bin', 'after.sh'), 'echo after >> hooks.log')
    await store.save({ ...state, configurationPath: configuration })
    await expect(resetEnvironment('feature', source, true)).resolves.toBe(true)
    expect(await readFile(join(state.path, 'setup.sh'), 'utf8')).toContain('echo setup')
    expect(await readFile(join(state.path, 'hooks.log'), 'utf8')).toBe('setup\nafter\n')
    expect(await store.get('feature')).toMatchObject({ configurationPath: configuration, status: 'ready' })
  })

  it('runs only the worktree hooks again and neither checks nor runs the source hooks', async () => {
    const { base, source, state, store } = fixture
    const configuration = join(base, 'shared.wt.yml')
    await writeFile(configuration, [
      'hooks:',
      '  source:',
      '    before_create: missing-source-hook.sh',
      '    after_create:',
      '      script: echo source >> source-hooks.log',
      '  worktree:',
      '    after_create:',
      '      script: echo worktree >> hooks.log',
    ].join('\n'))
    await store.save({ ...state, configurationPath: configuration })
    await expect(resetEnvironment('feature', source, true)).resolves.toBe(true)
    expect(await readFile(join(state.path, 'hooks.log'), 'utf8')).toBe('worktree\n')
    await expect(readFile(join(source, 'source-hooks.log'), 'utf8')).rejects.toThrow('ENOENT')
  })

  it('skips the source hooks of a nested layer as well', async () => {
    const { source, state, store } = fixture
    const hooks = {
      source: {
        after_create: { script: 'echo nested-source >> source-hooks.log' },
      },
      worktree: {
        after_create: { script: 'echo nested >> hooks.log' },
      },
    }
    await resetLocked(state, store, configSchema.parse({}), source, {
      nested: environment => [
        { hooks, environment, scope: 'plugin' },
      ],
    })
    expect(await readFile(join(state.path, 'hooks.log'), 'utf8')).toBe('nested\n')
    await expect(readFile(join(source, 'source-hooks.log'), 'utf8')).rejects.toThrow('ENOENT')
  })

  it('rejects a copied hook that only exists in the worktree before changing anything', async () => {
    const { base, source, state, store } = fixture
    const configuration = join(base, 'shared.wt.yml')
    await writeFile(configuration, 'copy:\n  - scripts\nhooks:\n  worktree:\n    before_create: scripts/setup.sh\n')
    await mkdir(join(source, 'scripts'))
    await writeScript(join(state.path, 'scripts', 'setup.sh'), 'true')
    await store.save({ ...state, configurationPath: configuration })
    await expect(resetEnvironment('feature', source, true)).rejects.toThrow(`hooks.worktree.before_create: scripts/setup.sh is missing or not executable in ${source}`)
    expect(mocks.cloneNamedVolumes).not.toHaveBeenCalled()
    expect(await store.get('feature')).toMatchObject({ status: 'ready' })
  })

  it('rejects a copy path that is missing from the source checkout', async () => {
    const { source } = fixture
    await writeFile(join(source, '.wt.yml'), 'copy:\n  - .env\n')
    await expect(resetEnvironment('feature', source, true)).rejects.toThrow('ENOENT')
    expect(mocks.cloneNamedVolumes).not.toHaveBeenCalled()
  })

  it('ignores the source checkout configuration when the environment was created without one', async () => {
    const { source, state, store } = fixture
    await writeFile(join(source, '.wt.yml'), 'copy:\n  - .env\n')
    await store.save({ ...state, configurationPath: null })
    await expect(resetEnvironment('feature', source, true)).resolves.toBe(true)
    expect(await store.get('feature')).toMatchObject({ status: 'ready' })
  })
})

describe('refusing a reset that cannot succeed', () => {
  it('points to wt rm when the worktree directory is missing', async () => {
    const { source, state } = fixture
    await rm(state.path, { recursive: true })
    await expect(resetEnvironment('feature', source, true)).rejects.toThrow(`Worktree directory is missing: ${state.path}. Run wt rm feature to clean up its resources.`)
    expect(mocks.cloneNamedVolumes).not.toHaveBeenCalled()
  })

  it('asks to restore a source checkout that is gone', async () => {
    const { base, source, state, store } = fixture
    const missing = join(base, 'moved-source')
    await store.save({ ...state, sourceWorktreePath: missing })
    const failure = resetEnvironment('feature', source, true)
    await expect(failure).rejects.toThrow(`Source worktree ${missing} is unavailable. Restore it before resetting feature.`)
    await expect(failure).rejects.toMatchObject({
      cause: expect.objectContaining({ code: 'ENOENT' }),
    })
  })

  it('asks to finish an interrupted removal instead of resetting', async () => {
    const { source, state, store } = fixture
    await store.save({ ...state, status: 'removing' })
    await expect(resetEnvironment('feature', source, true)).rejects.toThrow('Removal of feature is incomplete. Retry wt rm feature.')
    expect(mocks.cloneNamedVolumes).not.toHaveBeenCalled()
    const unlock = await store.lockWorktree('feature')
    await unlock()
  })

  it('refuses to reset a worktree that hosts a worktree of another repository', async () => {
    const { base, source, state, store } = fixture
    const attachment = {
      gitCommonDir: join(base, 'plugin', '.git'),
      name: 'plugin-feature',
      path: join(state.path, 'plugin'),
    }
    await store.save({ ...state, attachment })
    await new AttachedStore(attachment.gitCommonDir).save({
      schemaVersion: 1,
      name: 'plugin-feature',
      path: attachment.path,
      branch: 'feature',
      sourceWorktreePath: join(base, 'plugin'),
      configurationPath: null,
      mountPath: 'plugin',
      host: {
        gitCommonDir: join(source, '.git'),
        repositoryRoot: source,
        name: 'feature',
      },
      status: 'ready',
    })
    await expect(resetEnvironment('feature', source, true)).rejects.toThrow(`Worktree feature hosts ${attachment.path}. Run wt reset plugin-feature from that repository instead.`)
    expect(mocks.cloneNamedVolumes).not.toHaveBeenCalled()
  })
})
