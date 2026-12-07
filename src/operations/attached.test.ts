import type { ConfirmationRequest } from './confirmation.js'
import { execFile } from 'node:child_process'
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttachedStore, StateStore } from '../state/store.js'
import { composeOperation, createEnvironment, inspectEnvironment, listEnvironmentNames, listEnvironments, removeEnvironment, resetEnvironment, resolveEnvironmentName, runningEnvironmentNames } from './commands.js'

const execFileAsync = promisify(execFile)
const mocks = vi.hoisted(() => ({
  discoverComposeSource: vi.fn(),
  resolveSourceVolumes: vi.fn(),
  cloneNamedVolumes: vi.fn(),
  runCompose: vi.fn(),
  docker: vi.fn(),
}))
vi.mock('../docker/compose.js', async original => ({
  ...await original<typeof import('../docker/compose.js')>(),
  ...mocks,
}))
vi.mock('../docker/orbstack.js', async original => ({
  ...await original<typeof import('../docker/orbstack.js')>(),
  orbstackNetwork: async () => undefined,
  projectUrls: async () => async () => undefined,
}))

const gitVariables = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'wt',
  GIT_AUTHOR_EMAIL: 'wt@example.test',
  GIT_COMMITTER_NAME: 'wt',
  GIT_COMMITTER_EMAIL: 'wt@example.test',
}

async function git(args: string[], cwd: string) {
  return (await execFileAsync('git', args, { cwd, encoding: 'utf8' })).stdout.trim()
}

const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')

function setTTY(value: boolean) {
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value })
}

function restoreTTY() {
  if (ttyDescriptor)
    Object.defineProperty(process.stdin, 'isTTY', ttyDescriptor)
  else
    Reflect.deleteProperty(process.stdin, 'isTTY')
}

async function initRepository(path: string) {
  await git(['init', '-q', '-b', 'main'], path)
  await git(['add', '.'], path)
  await git(['commit', '-q', '-m', 'fixture'], path)
}

let base: string
let host: string
let plugin: string
let hostWorktree: string
let pluginWorktree: string
const saved = { ...process.env }

beforeEach(async () => {
  vi.resetAllMocks()
  Object.assign(process.env, gitVariables)
  base = await realpath(await mkdtemp(join(tmpdir(), 'wt-attached-')))
  host = join(base, 'host')
  plugin = join(host, 'plugins', 'demo')
  hostWorktree = join(base, 'worktrees', 'demo--feat--x')
  pluginWorktree = join(hostWorktree, 'plugins', 'demo')
  await mkdir(plugin, { recursive: true })
  await writeFile(join(host, '.gitignore'), 'plugins/\n.wt.yml\n')
  await writeFile(join(host, 'compose.yml'), 'services: {}\n')
  await initRepository(host)
  await writeFile(join(host, '.wt.yml'), 'hooks:\n  worktree:\n    after_create:\n      script: printf host > host-after\n')
  await writeFile(join(plugin, '.gitignore'), '.wt.yml\nlocal.env\nhook.env\n')
  await writeFile(join(plugin, 'plugin.txt'), 'plugin\n')
  await initRepository(plugin)
  await writeFile(join(plugin, 'local.env'), 'copied\n')
  await writeFile(join(plugin, '.wt.yml'), 'host:\n  path: ../..\ncopy:\n  - local.env\nhooks:\n  worktree:\n    after_create:\n      script: |\n        set -eu\n        test -f "$HOST_WORKTREE_PATH/host-after"\n        printf "%s|%s|%s|%s" "$WORKTREE_BRANCH" "$HOST_WORKTREE_NAME" "$COMPOSE_PROJECT_NAME" "$PWD" > hook.env\n')
  mocks.discoverComposeSource.mockImplementation(async (root: string) => ({
    files: [
      join(root, 'compose.yml'),
    ],
    project: 'host-source',
    workingDir: root,
  }))
  mocks.resolveSourceVolumes.mockResolvedValue({})
  mocks.cloneNamedVolumes.mockResolvedValue({})
  mocks.runCompose.mockResolvedValue('')
  mocks.docker.mockResolvedValue('')
})

afterEach(async () => {
  process.env = { ...saved }
  restoreTTY()
  await rm(base, { recursive: true, force: true })
})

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

describe('managing attached worktrees', () => {
  it('refuses to remove or reset the host environment from the host repository', async () => {
    await create()
    await expect(removeEnvironment('demo/feat/x', host, true)).rejects.toThrow('Run wt rm feat/x from that repository instead.')
    await expect(resetEnvironment('demo/feat/x', host, true)).rejects.toThrow('Run wt reset feat/x from that repository instead.')
  })

  it('resets both layers and keeps uncommitted work in the attached worktree', async () => {
    await create()
    await writeFile(join(pluginWorktree, 'work.txt'), 'draft\n')
    await writeFile(join(plugin, 'local.env'), 'refreshed\n')
    await rm(join(hostWorktree, 'host-after'))
    let request: ConfirmationRequest | undefined
    const confirm = vi.fn(async (value: ConfirmationRequest) => {
      request = value
      return true
    })
    setTTY(true)
    await expect(resetEnvironment('feat/x', plugin, false, confirm)).resolves.toBe(true)
    expect(request?.details).toContainEqual({ label: 'Replaced paths', value: 'plugins/demo/local.env' })
    expect(await readFile(join(pluginWorktree, 'local.env'), 'utf8')).toBe('refreshed\n')
    expect(await readFile(join(pluginWorktree, 'work.txt'), 'utf8')).toBe('draft\n')
    expect(await readFile(join(hostWorktree, 'host-after'), 'utf8')).toBe('host')
    expect(await attachedState()).toMatchObject({ status: 'ready' })
    confirm.mockResolvedValue(false)
    await expect(resetEnvironment('feat/x', plugin, false, confirm)).resolves.toBe(false)
  })

  it('shows uncommitted changes before removal and removes both worktrees while keeping the branch', async () => {
    await create()
    await writeFile(join(pluginWorktree, 'plugin.txt'), 'changed\n')
    setTTY(true)
    const confirm = vi.fn(async () => false)
    await expect(removeEnvironment('feat/x', plugin, false, confirm)).resolves.toBe(false)
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.arrayContaining([
        { label: 'Uncommitted changes', value: '1 file' },
      ]),
    }))
    await writeFile(join(pluginWorktree, 'notes.txt'), 'new\n')
    await expect(removeEnvironment('feat/x', plugin, false, confirm)).resolves.toBe(false)
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      details: expect.arrayContaining([
        { label: 'Uncommitted changes', value: '2 files' },
      ]),
    }))
    await expect(removeEnvironment('feat/x', pluginWorktree, true)).rejects.toThrow('change directory')
    await expect(removeEnvironment('feat/x', plugin, true)).resolves.toBe(true)
    await expect(access(hostWorktree)).rejects.toThrow()
    expect(await git(['branch', '--list', 'feat/x'], plugin)).toContain('feat/x')
    expect(await attachedState()).toBeUndefined()
    expect(await hostState()).toBeUndefined()
  })

  it('requires a terminal or --force for destructive commands', async () => {
    await create()
    setTTY(false)
    await expect(removeEnvironment('feat/x', plugin)).rejects.toThrow('wt rm requires an interactive terminal')
    await expect(resetEnvironment('feat/x', plugin)).rejects.toThrow('wt reset requires an interactive terminal')
    const preview = vi.fn(async () => false)
    await expect(removeEnvironment('feat/x', plugin, false, preview)).resolves.toBe(false)
    await expect(resetEnvironment('feat/x', plugin, false, preview)).resolves.toBe(false)
    expect(preview).toHaveBeenCalledTimes(2)
  })

  it('lists no replaced paths when neither checkout copies files', async () => {
    await create()
    await writeFile(join(plugin, '.wt.yml'), 'host:\n  path: ../..\n')
    setTTY(true)
    const confirm = vi.fn(async () => false)
    await expect(resetEnvironment('feat/x', plugin, false, confirm)).resolves.toBe(false)
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.arrayContaining([
        { label: 'Replaced paths', value: 'none' },
        { label: 'Recreated volumes', value: 'none' },
      ]),
    }))
  })
})

describe('removing attached worktrees after outside changes', () => {
  it('removes an attached worktree whose directories were deleted by hand', async () => {
    await create()
    await rm(hostWorktree, { recursive: true, force: true })
    await expect(removeEnvironment('feat/x', plugin, true)).resolves.toBe(true)
    expect(await git(['worktree', 'list', '--porcelain'], plugin)).not.toContain(pluginWorktree)
    expect(await git(['worktree', 'list', '--porcelain'], host)).not.toContain(hostWorktree)
    expect(await attachedState()).toBeUndefined()
    expect(await hostState()).toBeUndefined()
  })

  it('forgets an unregistered attached worktree whose host environment is gone', async () => {
    await create()
    const state = (await attachedState())!
    await new AttachedStore(join(plugin, '.git')).save({
      ...state,
      host: { ...state.host, name: 'gone' },
    })
    await git([
      'worktree',
      'remove',
      '--force',
      pluginWorktree,
    ], plugin)
    setTTY(true)
    const confirm = vi.fn(async () => true)
    await expect(removeEnvironment('feat/x', plugin, false, confirm)).resolves.toBe(true)
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      details: [
        { label: 'Directory', value: pluginWorktree },
      ],
    }))
    expect(await attachedState()).toBeUndefined()
    expect(await hostState()).toMatchObject({ status: 'ready' })
  })

  it('keeps an unregistered directory at the attached worktree path', async () => {
    await create()
    await git([
      'worktree',
      'remove',
      '--force',
      pluginWorktree,
    ], plugin)
    await mkdir(pluginWorktree)
    await writeFile(join(pluginWorktree, 'keep.txt'), 'mine\n')
    await expect(removeEnvironment('feat/x', plugin, true)).rejects.toThrow(`Unregistered worktree directory still exists at ${pluginWorktree}. Move it out of the way and retry wt rm feat/x.`)
    expect(await readFile(join(pluginWorktree, 'keep.txt'), 'utf8')).toBe('mine\n')
    expect(await hostState()).toMatchObject({ status: 'ready' })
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

describe('resetting attached worktrees that cannot be reset', () => {
  it('refuses to reset an attached worktree whose directory is missing', async () => {
    await create()
    await rm(pluginWorktree, { recursive: true, force: true })
    await expect(resetEnvironment('feat/x', plugin, true)).rejects.toThrow(`Worktree directory is missing: ${pluginWorktree}. Run wt rm feat/x to clean up its resources.`)
  })

  it('refuses to reset an attached worktree whose removal is incomplete', async () => {
    await create()
    const state = (await attachedState())!
    await new AttachedStore(join(plugin, '.git')).save({ ...state, status: 'removing' })
    await expect(resetEnvironment('feat/x', plugin, true)).rejects.toThrow('Removal of feat/x is incomplete. Retry wt rm feat/x.')
    expect(await attachedState()).toMatchObject({ status: 'removing' })
  })

  it('marks the attached worktree failed when a reset hook fails', async () => {
    await create()
    await writeFile(join(plugin, '.wt.yml'), 'host:\n  path: ../..\nhooks:\n  worktree:\n    after_create:\n      script: exit 3\n')
    await expect(resetEnvironment('feat/x', plugin, true)).rejects.toThrow()
    expect(await attachedState()).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('(3)'),
    })
  })
})

describe('locating the host checkout', () => {
  it('refuses a host checkout that already has a directory at the attached path', async () => {
    await execFileAsync('git', ['add', '-f', 'plugins/demo'], { cwd: host })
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
