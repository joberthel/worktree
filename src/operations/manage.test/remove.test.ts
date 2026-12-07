import type { ConfirmationRequest } from '../confirmation.js'
import type { ManageFixture } from './fixture.js'
import { access, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttachedStore } from '../../state/store.js'
import { removeEnvironment } from '../manage.js'
import { discardedPath } from '../remove-worktree.js'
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

let fixture: ManageFixture

beforeEach(async () => {
  fixture = await createFixture(mocks)
})

afterEach(async () => {
  await removeFixture(fixture)
})

describe('removing Docker resources and the Git worktree', () => {
  it('removes by project labels with broken config and reports an unregistered directory', async () => {
    const { source, state, store } = fixture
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

  it('removes the registered Git worktree and the project networks, volumes and built images', async () => {
    const { source, state, store } = fixture
    await writeFile(state.overridePath, 'volumes: {}\n')
    let pruned = false
    mocks.git.mockImplementation(async (args: string[]) => {
      if (args[1] === 'list') {
        return `worktree ${source}\0branch refs/heads/main\0\0${pruned
          ? ''
          : `worktree ${state.path}\0branch refs/heads/feature\0\0`}`
      }
      pruned = true
      return ''
    })
    mocks.docker.mockImplementation(async (args: string[]) => {
      if (args[1] === 'inspect')
        return '{"com.wt.repository":"repo","com.wt.worktree":"feature"}'
      if (args[0] === 'network' && args[1] === 'ls')
        return 'wt-repo-feature_default'
      if (args[0] === 'volume' && args[1] === 'ls' && args.includes(`label=com.docker.compose.project=${state.projectName}`))
        return 'wt-repo-feature_cache'
      if (args[0] === 'image' && args[1] === 'ls')
        return `${state.projectName}-web:latest\npostgres:16\n${state.projectName}-worker:<none>`
      return ''
    })
    const events: string[] = []
    await expect(removeEnvironment('feature', source, true, undefined, event => events.push(`${event.status} ${event.label}`))).resolves.toBe(true)
    expect(mocks.git).toHaveBeenCalledWith(['worktree', 'prune'], source)
    await expect(access(state.path)).rejects.toThrow('ENOENT')
    await expect(access(discardedPath(state.path))).rejects.toThrow('ENOENT')
    expect(mocks.docker).toHaveBeenCalledWith(['network', 'rm', 'wt-repo-feature_default'], source)
    expect(mocks.docker).toHaveBeenCalledWith(['volume', 'rm', 'wt-repo-feature_cache'], source)
    expect(mocks.docker).toHaveBeenCalledWith(['image', 'rm', `${state.projectName}-web:latest`], source)
    expect(mocks.docker).toHaveBeenCalledWith(['volume', 'rm', 'old'], source)
    expect(events).toContain('completed Removing Git worktree')
    await expect(store.find('feature')).resolves.toBeUndefined()
    await expect(access(state.overridePath)).rejects.toThrow('ENOENT')
  })

  it('removes an orphaned clone left by an older reset using both ownership labels', async () => {
    const { source, state } = fixture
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
})

describe('checking volume ownership', () => {
  it('preserves unowned volumes and state for retry', async () => {
    const { source, store } = fixture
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

  it('refuses to remove a volume whose labels Docker does not report', async () => {
    const { source } = fixture
    mocks.docker.mockResolvedValue('')
    await expect(removeEnvironment('feature', source, true)).rejects.toThrow('Refusing to remove volume old')
    expect(mocks.docker).not.toHaveBeenCalledWith(['volume', 'rm', 'old'], source)
  })

  it('skips volumes that are already gone and stops on other inspection failures', async () => {
    const { source, state, store } = fixture
    await rm(state.path, { recursive: true })
    mocks.docker.mockImplementation(async (args: string[]) => {
      if (args[1] === 'inspect')
        throw new Error('Error response from daemon: get old: no such volume')
      return ''
    })
    await expect(removeEnvironment('feature', source, true)).resolves.toBe(true)
    expect(mocks.docker).not.toHaveBeenCalledWith(['volume', 'rm', 'old'], source)
    await store.save(state)
    mocks.docker.mockImplementation(async (args: string[]) => {
      if (args[1] === 'inspect')
        throw new Error('permission denied')
      return ''
    })
    await expect(removeEnvironment('feature', source, true)).rejects.toThrow('permission denied')
    expect(await store.get('feature')).toMatchObject({ status: 'removing' })
  })
})

describe('refusing unsafe removals', () => {
  it('refuses to remove the worktree that contains the current directory', async () => {
    const { state } = fixture
    const nested = join(state.path, 'src')
    await mkdir(nested)
    await expect(removeEnvironment('feature', state.path, true)).rejects.toThrow(`Current directory is inside ${state.path}`)
    await expect(removeEnvironment('feature', nested, true)).rejects.toThrow('change directory before removing it')
    expect(mocks.docker).not.toHaveBeenCalled()
  })

  it('refuses to remove a worktree that hosts a worktree of another repository', async () => {
    const { base, source, state, store } = fixture
    const attachment = {
      gitCommonDir: join(base, 'plugin', '.git'),
      name: 'feature',
      path: join(state.path, 'plugin'),
    }
    await store.save({ ...state, attachment })
    await new AttachedStore(attachment.gitCommonDir).save({
      schemaVersion: 1,
      name: 'feature',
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
    await expect(removeEnvironment('feature', source, true)).rejects.toThrow(`Worktree feature hosts ${attachment.path}. Run wt rm feature from that repository instead.`)
    expect(mocks.docker).not.toHaveBeenCalled()
    await new AttachedStore(attachment.gitCommonDir).remove('feature')
    await rm(state.path, { recursive: true })
    await expect(removeEnvironment('feature', source, true)).resolves.toBe(true)
  })
})

describe('confirming a removal', () => {
  it('describes what is lost and removes the worktree once confirmed', async () => {
    const { source, state, store } = fixture
    await rm(state.path, { recursive: true })
    await store.save({ ...state, branch: '', volumes: {} })
    const confirm = vi.fn(async (_request: ConfirmationRequest) => true)
    await withTTY(true, async () => {
      await expect(removeEnvironment('feature', source, false, confirm)).resolves.toBe(true)
    })
    expect(confirm).toHaveBeenCalledWith({
      title: 'Remove worktree feature?',
      details: [
        { label: 'Directory', value: state.path },
        { label: 'Compose project', value: state.projectName },
        { label: 'Volumes', value: 'none' },
      ],
      note: 'Uncommitted changes in the worktree and all data in its volumes will be lost.',
      action: 'Remove',
    })
    await expect(store.find('feature')).resolves.toBeUndefined()
  })

  it('stops when the worktree changed while the confirmation was open', async () => {
    const { source, state, store } = fixture
    await withTTY(true, async () => {
      await expect(removeEnvironment('feature', source, false, async (request) => {
        expect(request.note).toContain('The branch feature is kept.')
        await store.save({ ...state, status: 'failed' })
        return true
      })).rejects.toThrow('Worktree feature changed while waiting. Retry the command.')
    })
    expect(await store.get('feature')).toMatchObject({ status: 'failed' })
    expect(mocks.docker).not.toHaveBeenCalled()
  })
})

describe('locking while removing', () => {
  it('removes a worktree while another one is busy and holds the repository lock only for Git', async () => {
    const { source, state, store } = fixture
    const busy = await store.lockWorktree('other')
    let pruned = false
    mocks.git.mockImplementation(async (args: string[]) => {
      await expect(store.lockRepository(0)).rejects.toMatchObject({ code: 'locked' })
      if (args[1] === 'list') {
        return pruned
          ? ''
          : `worktree ${state.path}\0\0`
      }
      pruned = true
      return ''
    })
    mocks.docker.mockImplementation(async (args: string[]) => {
      if (args[1] === 'inspect') {
        await (await store.lockRepository(0))()
        await expect(store.lockWorktree('feature')).rejects.toMatchObject({ code: 'locked' })
        return '{"com.wt.repository":"repo","com.wt.worktree":"feature"}'
      }
      return ''
    })
    await expect(removeEnvironment('feature', source, true)).resolves.toBe(true)
    expect(mocks.git).toHaveBeenCalledWith(['worktree', 'prune'], source)
    await busy()
  })

  it('refuses a worktree that another command holds', async () => {
    const { source, store } = fixture
    const unlock = await store.lockWorktree('feature')
    await expect(removeEnvironment('feature', source, true)).rejects.toMatchObject({ code: 'locked' })
    await unlock()
    expect(mocks.docker).not.toHaveBeenCalled()
    expect(await store.get('feature')).toMatchObject({ status: 'ready' })
  })
})
