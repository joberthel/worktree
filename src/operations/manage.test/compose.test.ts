import type { ProgressEvent } from '../progress.js'
import type { ManageFixture } from './fixture.js'
import { rm, writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { composeOperation, runManagedCompose } from '../manage.js'
import { createFixture, removeFixture } from './fixture.js'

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

let fixture: ManageFixture

beforeEach(async () => {
  fixture = await createFixture(mocks)
})

afterEach(async () => {
  await removeFixture(fixture)
})

describe('running Compose for a managed worktree', () => {
  it('starts the saved Compose project while holding only the worktree lock', async () => {
    const { source, state, store } = fixture
    mocks.runCompose.mockImplementationOnce(async () => {
      await expect(store.lockWorktree('feature')).rejects.toThrow('locked')
      await (await store.lockWorktree('other'))()
      await (await store.lockRepository(0))()
      return 'started'
    })
    await expect(composeOperation('feature', 'start', [], source)).resolves.toBe('started')
    expect(mocks.runCompose).toHaveBeenCalledWith(state, state.composeFiles, ['up', '-d'], expect.objectContaining({ inherit: false }))
    const unlock = await store.lockWorktree('feature')
    await unlock()
  })

  it('maps stop and restart to Compose commands and reports their progress', async () => {
    const { source, state } = fixture
    const events: ProgressEvent[] = []
    mocks.runCompose.mockImplementation(async (_state, _files, _args, { onOutput }) => {
      onOutput('done\n', 'stdout')
      return ''
    })
    await composeOperation('feature', 'stop', [], source, event => events.push(event))
    await composeOperation('feature', 'restart', [], source, event => events.push(event))
    expect(mocks.runCompose).toHaveBeenNthCalledWith(1, state, state.composeFiles, ['stop'], expect.anything())
    expect(mocks.runCompose).toHaveBeenNthCalledWith(2, state, state.composeFiles, ['restart'], expect.anything())
    expect(events).toEqual([
      { label: 'Stopping Docker Compose services', status: 'started' },
      {
        label: 'Stopping Docker Compose services',
        status: 'log',
        text: 'done\n',
        stream: 'stdout',
      },
      { label: 'Stopping Docker Compose services', status: 'completed' },
      { label: 'Restarting Docker Compose services', status: 'started' },
      {
        label: 'Restarting Docker Compose services',
        status: 'log',
        text: 'done\n',
        stream: 'stdout',
      },
      { label: 'Restarting Docker Compose services', status: 'completed' },
    ])
  })

  it('passes docker arguments through to an inherited terminal without locking, even before setup finished', async () => {
    const { source, state, store } = fixture
    await store.save({ ...state, status: 'creating' })
    const events: ProgressEvent[] = []
    mocks.runCompose.mockImplementationOnce(async () => {
      const unlock = await store.lockWorktree('feature')
      await unlock()
      return ''
    })
    await composeOperation('feature', 'docker', ['logs', '-f'], source, event => events.push(event))
    expect(mocks.runCompose).toHaveBeenCalledWith(expect.objectContaining({ status: 'creating' }), state.composeFiles, ['logs', '-f'], expect.objectContaining({ inherit: true }))
    expect(events[0]).toEqual({ label: 'Running docker compose logs -f', status: 'started' })
  })
})

describe('refusing Compose for an unusable worktree', () => {
  it('refuses to run Compose when the worktree directory is missing', async () => {
    const { state } = fixture
    await rm(state.path, { recursive: true })
    await expect(runManagedCompose(state, 'start', [])).rejects.toThrow(`Worktree directory is missing: ${state.path}`)
    await expect(runManagedCompose(state, 'docker', ['ps'])).rejects.toThrow('Worktree directory is missing')
    expect(mocks.runCompose).not.toHaveBeenCalled()
  })

  it('refuses to start an unfinished setup and allows a failed reset that left its volume override', async () => {
    const { state } = fixture
    await expect(runManagedCompose({ ...state, status: 'creating' }, 'start', [])).rejects.toThrow('Worktree feature is creating. Run wt reset feature to retry setup or wt rm feature to remove it.')
    await expect(runManagedCompose({ ...state, status: 'failed' }, 'start', [])).rejects.toThrow('Worktree feature is failed.')
    expect(mocks.runCompose).not.toHaveBeenCalled()
    await writeFile(state.overridePath, 'volumes: {}\n')
    await runManagedCompose({ ...state, status: 'failed' }, 'start', [])
    expect(mocks.runCompose).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }), state.composeFiles, ['up', '-d'], expect.anything())
  })
})
