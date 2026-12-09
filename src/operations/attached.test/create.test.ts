import type { AttachedFixture } from './fixture.js'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttachedStore, StateStore } from '../../state/store.js'
import { composeOperation, createEnvironment, inspectEnvironment, listEnvironmentNames, listEnvironments, removeEnvironment, resetEnvironment, resolveEnvironmentName, runningEnvironmentNames } from '../commands.js'
import { createFixture, git, removeFixture } from './fixture.js'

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
let hostWorktree: string
let pluginWorktree: string

beforeEach(async () => {
  fixture = await createFixture(mocks)
  ;({ base, host, plugin, hostWorktree, pluginWorktree } = fixture)
})

afterEach(async () => removeFixture(fixture))

const create = async () => createEnvironment('feat/x', {}, plugin)
const attachedState = async () => new AttachedStore(join(plugin, '.git')).find('feat/x')
const hostState = async () => new StateStore(join(host, '.git')).find('demo/feat/x')

describe('creating attached worktrees', () => {
  it('creates the attached worktree inside a detached host worktree and runs both hook layers', async () => {
    const progress = vi.fn()
    await expect(createEnvironment('feat/x', {}, plugin, progress)).resolves.toMatchObject({ path: pluginWorktree })
    expect(await git(['rev-parse', '--abbrev-ref', 'HEAD'], hostWorktree)).toBe('HEAD')
    expect(await git(['branch', '--list'], host)).toBe('* main')
    expect(await git(['rev-parse', '--abbrev-ref', 'HEAD'], pluginWorktree)).toBe('feat/x')
    expect(await readFile(join(pluginWorktree, 'local.env'), 'utf8')).toBe('copied\n')
    const host_ = await hostState()
    expect(host_).toMatchObject({
      branch: '',
      status: 'ready',
      attachment: { name: 'feat/x', path: pluginWorktree },
    })
    expect(await readFile(join(pluginWorktree, 'hook.env'), 'utf8')).toBe(`feat/x|demo--feat--x|${host_!.projectName}|${pluginWorktree}`)
    expect(await attachedState()).toMatchObject({
      status: 'ready',
      mountPath: 'plugins/demo',
      host: { name: 'demo/feat/x' },
    })
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ label: 'Running demo worktree.after_create hook (inline script)' }))
  })

  it('runs both source before hooks before it creates either worktree', async () => {
    const hook = (script: string) => `hooks:\n  source:\n    before_create:\n      script: ${script}\n`
    await writeFile(join(host, '.wt.yml'), hook('test ! -e "$WORKTREE_PATH" && printf host > before.log'))
    await writeFile(join(plugin, '.wt.yml'), `host:\n  path: ../..\ncopy:\n  - local.env\n${hook('test ! -e "$HOST_WORKTREE_PATH" && test -f "$HOST_SOURCE_WORKTREE_PATH/before.log" && printf fresh > local.env')}`)
    await expect(create().then(async () => readFile(join(pluginWorktree, 'local.env'), 'utf8'))).resolves.toBe('fresh')
  })

  it('routes listing, inspection, name detection, and Compose commands to the host environment', async () => {
    await create()
    const { projectName } = (await hostState())!
    mocks.docker.mockResolvedValue(`${projectName}\trunning\tUp 1 minute`)
    expect(await listEnvironments(plugin)).toEqual([
      expect.objectContaining({
        name: 'feat/x',
        branch: 'feat/x',
        dockerStatus: 'running',
        projectName,
      }),
    ])
    const dockerCalls = mocks.docker.mock.calls.length
    expect(await listEnvironmentNames(plugin)).toEqual([
      { name: 'feat/x', branch: 'feat/x' },
    ])
    expect(await listEnvironmentNames(host)).toEqual([
      { name: 'demo/feat/x', branch: '' },
    ])
    expect(mocks.docker).toHaveBeenCalledTimes(dockerCalls)
    expect(await runningEnvironmentNames(plugin, 1000)).toEqual(new Set(['feat/x']))
    expect(await runningEnvironmentNames(host, 1000)).toEqual(new Set(['demo/feat/x']))
    expect(mocks.docker).toHaveBeenLastCalledWith(expect.arrayContaining(['ps']), host, { timeout: 1000 })
    mocks.docker.mockResolvedValue(`${projectName}\texited\tExited (137) 1 minute ago`)
    expect(await runningEnvironmentNames(plugin, 1000)).toEqual(new Set())
    mocks.docker.mockResolvedValue(`${projectName}\trunning\tUp 1 minute`)
    expect(await inspectEnvironment('feat/x', plugin)).toMatchObject({
      name: 'feat/x',
      path: pluginWorktree,
      host: { name: 'demo/feat/x', path: hostWorktree },
    })
    expect(await resolveEnvironmentName(undefined, pluginWorktree)).toBe('feat/x')
    expect(await resolveEnvironmentName(undefined, hostWorktree)).toBe('demo/feat/x')
    await composeOperation('feat/x', 'restart', [], plugin)
    await composeOperation('feat/x', 'docker', ['ps'], plugin)
    expect(mocks.runCompose).toHaveBeenLastCalledWith(expect.objectContaining({ projectName }), expect.any(Array), ['ps'], expect.anything())
  })

  it('reads the Docker statuses once to list own and attached worktrees', async () => {
    await create()
    const host_ = (await hostState())!
    await new StateStore(join(plugin, '.git')).save({ ...host_, name: 'own', attachment: undefined })
    mocks.docker.mockClear()
    expect((await listEnvironments(plugin)).map(({ name }) => name)).toEqual(['feat/x', 'own'])
    expect(mocks.docker.mock.calls.filter(([args]) => args[0] === 'ps')).toHaveLength(1)
  })
})

describe('locking attached worktrees', () => {
  it('locks the attached and host worktrees while they are set up, removed, and reset', async () => {
    const pluginStore = new StateStore(join(plugin, '.git'))
    const hostStore = new StateStore(join(host, '.git'))
    const expectBusy = async () => {
      await expect(pluginStore.lockWorktree('feat/x')).rejects.toMatchObject({ code: 'locked' })
      await expect(hostStore.lockWorktree('demo/feat/x')).rejects.toMatchObject({ code: 'locked' })
      await (await pluginStore.lockRepository(0))()
      await (await hostStore.lockRepository(0))()
      await (await hostStore.lockWorktree('other'))()
    }
    mocks.cloneNamedVolumes.mockImplementation(async () => {
      await expectBusy()
      return {}
    })
    await create()
    await resetEnvironment('feat/x', plugin, true)
    mocks.docker.mockImplementation(async (args: string[]) => {
      if (args[0] === 'ps')
        await expectBusy()
      return ''
    })
    await removeEnvironment('feat/x', plugin, true)
    expect(mocks.cloneNamedVolumes).toHaveBeenCalledTimes(2)
    expect(await attachedState()).toBeUndefined()
  })

  it('refuses to create an attached worktree whose host worktree is busy', async () => {
    const unlock = await new StateStore(join(host, '.git')).lockWorktree('demo/feat/x')
    await expect(create()).rejects.toThrow('Worktree demo/feat/x is busy')
    await unlock()
    expect(await attachedState()).toBeUndefined()
    expect(await git(['worktree', 'list', '--porcelain'], plugin)).not.toContain(pluginWorktree)
  })
})

describe('attached worktree failures', () => {
  it('marks the attached worktree failed when a hook fails and retries with its own name', async () => {
    await writeFile(join(plugin, '.wt.yml'), 'host:\n  path: ../..\nhooks:\n  worktree:\n    after_create:\n      script: exit 3\n')
    await expect(create()).rejects.toThrow('Run wt reset feat/x to retry setup or wt rm feat/x')
    expect(await attachedState()).toMatchObject({ status: 'failed' })
    await expect(composeOperation('feat/x', 'start', [], plugin)).rejects.toThrow('Worktree feat/x is failed')
    expect(await listEnvironments(plugin)).toEqual([
      expect.objectContaining({ status: 'failed' }),
    ])
    await expect(removeEnvironment('feat/x', plugin, true)).resolves.toBe(true)
  })

  it('forgets the attached worktree when the host environment was never created', async () => {
    mocks.resolveSourceVolumes.mockRejectedValue(new Error('no volumes'))
    await expect(create()).rejects.toThrow('no volumes')
    expect(await attachedState()).toBeUndefined()
  })

  it('forgets the attached worktree when Git cannot add the host worktree', async () => {
    const worktrees = join(base, 'worktrees')
    await mkdir(worktrees)
    await chmod(worktrees, 0o555)
    try {
      await expect(create()).rejects.toMatchObject({ code: 'command_failed' })
    }
    finally { await chmod(worktrees, 0o755) }
    expect(await attachedState()).toBeUndefined()
    expect(await hostState()).toBeUndefined()
  })

  it('reports a missing host environment and cleans up the attached state', async () => {
    await create()
    const state = (await attachedState())!
    await new AttachedStore(join(plugin, '.git')).save({
      ...state,
      host: { ...state.host, name: 'gone' },
    })
    expect(await inspectEnvironment('feat/x', plugin)).toMatchObject({
      projectName: '-',
      host: { path: '-' },
    })
    expect(await listEnvironments(plugin)).toEqual([
      expect.objectContaining({ dockerStatus: 'missing', projectName: '-' }),
    ])
    await expect(resetEnvironment('feat/x', plugin, true)).rejects.toThrow('Host environment gone is missing')
  })
})
