import type { EnvironmentState } from '../state/store.js'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StateStore } from '../state/store.js'
import { composeOperation, inspectEnvironment, listEnvironments, removeEnvironment, resetEnvironment, resolveEnvironmentName } from './manage.js'

const mocks = vi.hoisted(() => ({
  git: vi.fn(),
  repositoryInfo: vi.fn(),
  docker: vi.fn(),
  cloneNamedVolumes: vi.fn(),
  resolveSourceVolumes: vi.fn(),
  prepareVolumeCopy: vi.fn(),
  runCompose: vi.fn(),
}))
vi.mock('../git/repository.js', async original => ({
  ...await original<typeof import('../git/repository.js')>(),
  git: mocks.git,
  repositoryInfo: mocks.repositoryInfo,
}))
vi.mock('../docker/compose.js', async original => ({
  ...await original<typeof import('../docker/compose.js')>(),
  docker: mocks.docker,
  cloneNamedVolumes: mocks.cloneNamedVolumes,
  resolveSourceVolumes: mocks.resolveSourceVolumes,
  prepareVolumeCopy: mocks.prepareVolumeCopy,
  runCompose: mocks.runCompose,
}))

describe('managed worktree lifecycle', () => {
  let base: string
  let source: string
  let state: EnvironmentState
  let store: StateStore

  beforeEach(async () => {
    vi.resetAllMocks()
    base = await realpath(await mkdtemp(join(tmpdir(), 'wt-manage-')))
    source = join(base, 'source')
    const common = join(source, '.git')
    store = new StateStore(common)
    state = {
      schemaVersion: 1,
      repositoryId: 'repo',
      name: 'feature',
      path: join(base, 'feature'),
      branch: 'feature',
      sourceWorktreePath: source,
      sourceProject: 'parent',
      composeFiles: [
        join(source, 'compose.yml'),
      ],
      overridePath: join(store.directory, 'feature.compose.yml'),
      projectName: 'wt-repo-feature',
      volumes: { db: 'old' },
      status: 'ready',
    }
    await mkdir(state.path)
    await store.save(state)
    mocks.repositoryInfo.mockResolvedValue({ root: source, repositoryRoot: source, gitCommonDir: common })
    mocks.git.mockResolvedValue('')
    mocks.docker.mockImplementation(async (args: string[]) => {
      if (args[0] === 'volume' && args[1] === 'inspect')
        return '{"com.wt.repository":"repo","com.wt.worktree":"feature"}'
      return ''
    })
    mocks.resolveSourceVolumes.mockResolvedValue({ db: 'source-volume' })
    mocks.prepareVolumeCopy.mockResolvedValue('image')
    mocks.cloneNamedVolumes.mockImplementation(async (_sources, _owner, _cwd, _image, record) => {
      await record('fresh', { db: 'fresh' })
      return { db: 'fresh' }
    })
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    await rm(base, { recursive: true, force: true })
  })

  it('propagates Docker status failures and reports successful one-shot services', async () => {
    mocks.docker.mockResolvedValueOnce(`${state.projectName}\trunning\tUp 1 second\n${state.projectName}\texited\tExited (0) 1 minute ago`)
    expect(await listEnvironments(source)).toEqual([
      expect.objectContaining({ dockerStatus: 'running (1 exited)' }),
    ])
    mocks.docker.mockRejectedValueOnce(new Error('daemon unavailable'))
    await expect(listEnvironments(source)).rejects.toThrow('daemon unavailable')
    mocks.docker.mockResolvedValueOnce('p-web-1\tweb\trunning\tUp 1 second\np-db-1\tdb\trunning\tUp 2 seconds (healthy)\nloose\t\texited\tExited (1) 1 minute ago')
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

  it('detects the current checkout and uses the saved Compose project', async () => {
    expect(await resolveEnvironmentName('feature', source)).toBe('feature')
    await expect(resolveEnvironmentName(undefined, source)).rejects.toThrow('not inside a managed worktree')
    mocks.repositoryInfo.mockResolvedValueOnce({
      root: state.path,
      gitCommonDir: join(source, '.git'),
    })
    await expect(resolveEnvironmentName(undefined, state.path)).resolves.toBe('feature')
    await composeOperation('feature', 'start', [], source)
    expect(mocks.runCompose).toHaveBeenCalledWith(state, state.composeFiles, ['up', '-d'], expect.anything())
  })

  it('preflights nested source volumes and swaps only after cloning succeeds', async () => {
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
    mocks.resolveSourceVolumes.mockRejectedValueOnce(new Error('source db missing'))
    await expect(resetEnvironment('feature', source, true)).rejects.toThrow('source db missing')
    expect(await store.get('feature')).toEqual(state)
    expect(mocks.cloneNamedVolumes).not.toHaveBeenCalled()
    expect(mocks.docker).not.toHaveBeenCalled()
  })

  it('keeps active and staged volumes tracked when cloning fails', async () => {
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

  it('requires a TTY or explicit force and includes affected children in the confirmation', async () => {
    await store.save({
      ...state,
      name: 'child',
      sourceProject: state.projectName,
      projectName: 'another',
    })
    const wasTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false })
    try {
      await expect(removeEnvironment('feature', source)).rejects.toThrow('requires an interactive terminal')
      await expect(resetEnvironment('feature', source)).rejects.toThrow('requires an interactive terminal')
      Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true })
      const decline = vi.fn().mockResolvedValue(false)
      await expect(removeEnvironment('feature', source, false, decline)).resolves.toBe(false)
      expect(decline).toHaveBeenCalledWith(expect.objectContaining({
        details: expect.arrayContaining([
          expect.objectContaining({ value: 'child' }),
        ]),
      }))
      await expect(resetEnvironment('feature', source, false, decline)).resolves.toBe(false)
      expect(mocks.docker).not.toHaveBeenCalled()
    }
    finally {
      if (wasTTY)
        Object.defineProperty(process.stdin, 'isTTY', wasTTY)
      else
        Reflect.deleteProperty(process.stdin, 'isTTY')
    }
  })

  it('removes by project labels with broken config and reports an unregistered directory', async () => {
    await writeFile(state.overridePath, 'broken YAML [')
    mocks.docker.mockResolvedValueOnce('container').mockResolvedValueOnce('').mockResolvedValueOnce('')
    await expect(removeEnvironment('feature', source, true)).rejects.toThrow('Unregistered worktree directory')
    expect(mocks.docker).toHaveBeenCalledWith(['rm', '--volumes', 'container'], source)
    expect(mocks.runCompose).not.toHaveBeenCalled()
    expect(await store.get('feature')).toMatchObject({ status: 'removing' })
    await rm(state.path, { recursive: true })
    await expect(removeEnvironment('feature', source, true)).resolves.toBe(true)
    await expect(store.get('feature')).rejects.toThrow('No managed worktree')
  })

  it('removes an orphaned clone left by an older reset using both ownership labels', async () => {
    await rm(state.path, { recursive: true })
    mocks.docker.mockImplementation(async (args: string[]) => {
      if (args.includes('inspect'))
        return '{"com.wt.repository":"repo","com.wt.worktree":"feature"}'
      if (args.includes('label=com.wt.repository=repo') && args.includes('label=com.wt.worktree=feature'))
        return 'legacy-orphan'
      return ''
    })
    await expect(removeEnvironment('feature', source, true)).resolves.toBe(true)
    expect(mocks.docker).toHaveBeenCalledWith(['volume', 'rm', 'legacy-orphan'], source)
  })

  it('preserves unowned volumes and state for retry', async () => {
    mocks.docker.mockImplementation(async (args: string[]) => args.includes('inspect')
      ? 'null'
      : '')
    await expect(removeEnvironment('feature', source, true)).rejects.toThrow('ownership labels do not match')
    expect(await store.get('feature')).toMatchObject({
      status: 'removing',
      volumes: { db: 'old' },
    })
    expect(mocks.docker).not.toHaveBeenCalledWith(['volume', 'rm', 'old'], source)
  })
})
