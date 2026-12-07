import { describe, expect, it, vi } from 'vitest'
import { composeOperation, createEnvironment, removeEnvironment, resetEnvironment } from '../commands.js'
import { attachedState, cwd, environment, gitCommonDir, setupMocks } from './harness.js'

const mocks = await vi.hoisted(async () => (await import('./harness.js')).commandsMocks())
vi.mock('../../git/repository.js', () => ({ repositoryInfo: mocks.repositoryInfo }))
vi.mock('../../docker/orbstack.js', () => ({ projectUrls: mocks.projectUrls }))
vi.mock('../../state/store.js', async () => (await import('./harness.js')).storeModule(mocks))
vi.mock('../attached.js', () => ({
  attachedHost: mocks.attachedHost,
  createAttached: mocks.createAttached,
  removeAttached: mocks.removeAttached,
  resetAttached: mocks.resetAttached,
}))
vi.mock('../create.js', () => ({
  createManagedEnvironment: mocks.createManagedEnvironment,
  withCreateContext: mocks.withCreateContext,
}))
vi.mock('../manage.js', () => mocks.manage)

setupMocks(mocks)

describe('createEnvironment', () => {
  const repository = { root: cwd, gitCommonDir, repositoryRoot: cwd }
  const store = { kind: 'store' }
  const progress = vi.fn()

  function withContext(config: { host?: unknown }) {
    mocks.withCreateContext.mockImplementation(async (_name, _options, _cwd, _progress, create) => create(repository, store, { config, configurationPath: '/repo/main/.wt.yml' }))
  }

  it('creates an environment of the current repository when it has no host', async () => {
    withContext({})
    mocks.createManagedEnvironment.mockResolvedValue('created')
    await expect(createEnvironment('feature', { branch: 'topic' }, cwd, progress)).resolves.toBe('created')
    expect(mocks.withCreateContext).toHaveBeenCalledWith('feature', { branch: 'topic' }, cwd, progress, expect.any(Function))
    expect(mocks.createManagedEnvironment).toHaveBeenCalledWith('feature', { branch: 'topic' }, repository, store, {
      config: {},
      configurationPath: '/repo/main/.wt.yml',
      progress,
    })
    expect(mocks.createAttached).not.toHaveBeenCalled()
  })

  it('attaches the worktree to a host environment when the configuration names a host', async () => {
    const config = {
      host: { path: '../host' },
    }
    withContext(config)
    mocks.createAttached.mockResolvedValue('attached')
    await expect(createEnvironment('feature', {}, cwd, progress)).resolves.toBe('attached')
    expect(mocks.createAttached).toHaveBeenCalledWith('feature', {}, {
      repository,
      config,
      configurationPath: '/repo/main/.wt.yml',
    }, progress)
    expect(mocks.createManagedEnvironment).not.toHaveBeenCalled()
  })
})

describe('composeOperation', () => {
  const host = environment('host')

  it('runs Compose for an own environment directly', async () => {
    const progress = vi.fn()
    mocks.attached.find.mockResolvedValue(undefined)
    mocks.manage.composeOperation.mockResolvedValue('done')
    await expect(composeOperation('feature', 'stop', [], cwd, progress)).resolves.toBe('done')
    expect(mocks.manage.composeOperation).toHaveBeenCalledWith('feature', 'stop', [], cwd, progress)
  })

  it('runs Compose for the host environment under the lock of the host worktree', async () => {
    const unlock = vi.fn()
    mocks.attached.find.mockResolvedValue(attachedState('plugin'))
    mocks.store.lockWorktree.mockResolvedValue(unlock)
    mocks.store.get.mockResolvedValue(host)
    mocks.manage.runManagedCompose.mockResolvedValue('started')
    await expect(composeOperation('plugin', 'start', ['db'], cwd)).resolves.toBe('started')
    expect(mocks.storeDirectories).toContain('/host/.git')
    expect(mocks.store.lockWorktree).toHaveBeenCalledWith('host-plugin')
    expect(mocks.store.get).toHaveBeenCalledWith('host-plugin')
    expect(mocks.manage.runManagedCompose).toHaveBeenCalledWith(host, 'start', ['db'], undefined)
    expect(unlock).toHaveBeenCalledOnce()
  })

  it('releases the host lock when Compose fails', async () => {
    const unlock = vi.fn()
    mocks.attached.find.mockResolvedValue(attachedState('plugin'))
    mocks.store.lockWorktree.mockResolvedValue(unlock)
    mocks.store.get.mockResolvedValue(host)
    mocks.manage.runManagedCompose.mockRejectedValue(new Error('compose failed'))
    await expect(composeOperation('plugin', 'restart', [], cwd)).rejects.toThrow('compose failed')
    expect(unlock).toHaveBeenCalledOnce()
  })

  it('refuses lifecycle actions for an attached worktree that is not ready', async () => {
    mocks.attached.find.mockResolvedValue(attachedState('plugin', { status: 'failed' }))
    await expect(composeOperation('plugin', 'start', [], cwd)).rejects.toThrow('Worktree plugin is failed. Run wt reset plugin to retry setup or wt rm plugin to remove it.')
    expect(mocks.store.lockWorktree).not.toHaveBeenCalled()
  })

  it('passes Docker commands through without a lock, even when the worktree is not ready', async () => {
    mocks.attached.find.mockResolvedValue(attachedState('plugin', { status: 'creating' }))
    mocks.store.get.mockResolvedValue(host)
    mocks.manage.runManagedCompose.mockResolvedValue('logs')
    await expect(composeOperation('plugin', 'docker', ['logs'], cwd)).resolves.toBe('logs')
    expect(mocks.store.lockWorktree).not.toHaveBeenCalled()
  })
})

describe('removeEnvironment and resetEnvironment', () => {
  const confirm = vi.fn()
  const progress = vi.fn()

  it('route own environments to the environment operations', async () => {
    mocks.attached.find.mockResolvedValue(undefined)
    await removeEnvironment('feature', cwd)
    expect(mocks.manage.removeEnvironment).toHaveBeenCalledWith('feature', cwd, false, undefined, undefined)
    await resetEnvironment('feature', cwd)
    expect(mocks.manage.resetEnvironment).toHaveBeenCalledWith('feature', cwd, false, undefined, undefined)
    expect(mocks.removeAttached).not.toHaveBeenCalled()
    expect(mocks.resetAttached).not.toHaveBeenCalled()
  })

  it('route attached worktrees to the attached operations with their stores', async () => {
    const state = attachedState('plugin')
    mocks.attached.find.mockResolvedValue(state)
    const target = {
      state,
      attached: expect.objectContaining({ find: mocks.attached.find }),
      store: expect.objectContaining({ lockWorktree: mocks.store.lockWorktree }),
    }
    await removeEnvironment('plugin', cwd, true, confirm, progress)
    expect(mocks.removeAttached).toHaveBeenCalledWith(target, cwd, true, confirm, progress)
    await resetEnvironment('plugin', cwd, true, confirm, progress)
    expect(mocks.resetAttached).toHaveBeenCalledWith(target, true, confirm, progress)
    expect(mocks.storeDirectories).toEqual([gitCommonDir, gitCommonDir])
    expect(mocks.manage.removeEnvironment).not.toHaveBeenCalled()
    expect(mocks.manage.resetEnvironment).not.toHaveBeenCalled()
  })
})
