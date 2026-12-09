import type { ConfirmationRequest } from '../confirmation.js'
import type { AttachedFixture } from './fixture.js'
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttachedStore, StateStore } from '../../state/store.js'
import { createEnvironment, removeEnvironment, resetEnvironment } from '../commands.js'
import { createFixture, git, removeFixture, setTTY } from './fixture.js'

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
let host: string
let plugin: string
let hostWorktree: string
let pluginWorktree: string

beforeEach(async () => {
  fixture = await createFixture(mocks)
  ;({ host, plugin, hostWorktree, pluginWorktree } = fixture)
})

afterEach(async () => removeFixture(fixture))

const create = async () => createEnvironment('feat/x', {}, plugin)
const attachedState = async () => new AttachedStore(join(plugin, '.git')).find('feat/x')
const hostState = async () => new StateStore(join(host, '.git')).find('demo/feat/x')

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
