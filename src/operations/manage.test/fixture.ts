import type { Mock } from 'vitest'
import type { EnvironmentState } from '../../state/store.js'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { vi } from 'vitest'
import { StateStore } from '../../state/store.js'

/** The Git and Docker functions each test file replaces, so no daemon is needed. */
export interface ManageMocks {
  git: Mock
  repositoryInfo: Mock
  docker: Mock
  cloneNamedVolumes: Mock
  resolveSourceVolumes: Mock
  prepareVolumeCopy: Mock
  runCompose: Mock
}

export interface ManageFixture {
  base: string
  source: string
  common: string
  state: EnvironmentState
  store: StateStore
}

/**
 * Creates a source checkout and a saved, ready `feature` environment in a
 * temporary directory, and gives the mocks working defaults.
 */
export async function createFixture(mocks: ManageMocks): Promise<ManageFixture> {
  vi.resetAllMocks()
  const base = await realpath(await mkdtemp(join(tmpdir(), 'wt-manage-')))
  const source = join(base, 'source')
  const common = join(source, '.git')
  const store = new StateStore(common)
  const state: EnvironmentState = {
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
  mocks.cloneNamedVolumes.mockImplementation(async (_sources, _owner, _cwd, _image, record: (volume: string, volumes: Record<string, string>) => Promise<void>) => {
    await record('fresh', { db: 'fresh' })
    return { db: 'fresh' }
  })
  return { base, source, common, state, store }
}

export async function removeFixture(fixture: ManageFixture) {
  vi.restoreAllMocks()
  await rm(fixture.base, { recursive: true, force: true })
}

/** Runs `operation` while `process.stdin.isTTY` reports `isTTY`. */
export async function withTTY<T>(isTTY: boolean, operation: () => Promise<T>) {
  const previous = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: isTTY })
  try {
    return await operation()
  }
  finally {
    if (previous)
      Object.defineProperty(process.stdin, 'isTTY', previous)
    else
      Reflect.deleteProperty(process.stdin, 'isTTY')
  }
}
