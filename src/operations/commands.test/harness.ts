import type { Mock } from 'vitest'
import type { AttachedState, EnvironmentState } from '../../state/store.js'
import { beforeEach, vi } from 'vitest'

/** The Git, Docker, state and operation functions that the tests of commands.ts replace. */
export interface CommandsMocks {
  repositoryInfo: Mock
  attached: { find: Mock, list: Mock }
  store: { list: Mock, lockWorktree: Mock, get: Mock }
  /** The Git common directory of each StateStore created, in order. */
  storeDirectories: string[]
  projectUrls: Mock
  attachedHost: Mock
  createAttached: Mock
  removeAttached: Mock
  resetAttached: Mock
  createManagedEnvironment: Mock
  withCreateContext: Mock
  manage: Record<'composeOperation' | 'dockerStatuses' | 'inspectEnvironment' | 'inspectState' | 'listEnvironments' | 'removeEnvironment' | 'resetEnvironment' | 'resolveEnvironmentName' | 'runManagedCompose', Mock>
}

export function commandsMocks(): CommandsMocks {
  return {
    repositoryInfo: vi.fn(),
    attached: {
      find: vi.fn(),
      list: vi.fn(),
    },
    store: {
      list: vi.fn(),
      lockWorktree: vi.fn(),
      get: vi.fn(),
    },
    storeDirectories: [],
    projectUrls: vi.fn(),
    attachedHost: vi.fn(),
    createAttached: vi.fn(),
    removeAttached: vi.fn(),
    resetAttached: vi.fn(),
    createManagedEnvironment: vi.fn(),
    withCreateContext: vi.fn(),
    manage: {
      composeOperation: vi.fn(),
      dockerStatuses: vi.fn(),
      inspectEnvironment: vi.fn(),
      inspectState: vi.fn(),
      listEnvironments: vi.fn(),
      removeEnvironment: vi.fn(),
      resetEnvironment: vi.fn(),
      resolveEnvironmentName: vi.fn(),
      runManagedCompose: vi.fn(),
    },
  }
}

/** The replacement of state/store.js, whose stores use the mocks. */
export function storeModule(mocks: CommandsMocks) {
  return {
    AttachedStore: class {
      find = mocks.attached.find
      list = mocks.attached.list
    },
    StateStore: class {
      list = mocks.store.list
      lockWorktree = mocks.store.lockWorktree
      get = mocks.store.get

      constructor(gitCommonDir: string) {
        mocks.storeDirectories.push(gitCommonDir)
      }
    },
  }
}

export const cwd = '/repo/main'
export const gitCommonDir = '/repo/main/.git'

export function environment(name: string, overrides: Partial<EnvironmentState> = {}): EnvironmentState {
  return {
    schemaVersion: 1,
    repositoryId: 'repo',
    name,
    path: `/repo/${name}`,
    branch: name,
    sourceWorktreePath: cwd,
    sourceProject: 'main',
    composeFiles: ['compose.yml'],
    overridePath: `/repo/main/.git/wt/${name}.compose.yml`,
    projectName: `wt-repo-${name}`,
    volumes: {},
    status: 'ready',
    ...overrides,
  }
}

/** The `host` that wt ls and wt info report for an attached worktree of `/host`. */
export function hostLink(name: string, path: string) {
  return {
    name,
    path,
    repository: '/host',
    gitCommonDir: '/host/.git',
  }
}

export function attachedState(name: string, overrides: Partial<AttachedState> = {}): AttachedState {
  return {
    schemaVersion: 1,
    name,
    path: `/plugin/${name}`,
    branch: name,
    sourceWorktreePath: '/plugin/main',
    configurationPath: null,
    mountPath: 'plugins/plugin',
    host: { gitCommonDir: '/host/.git', repositoryRoot: '/host', name: `host-${name}` },
    status: 'ready',
    ...overrides,
  }
}

/** Resets the mocks before each test and gives them working defaults. */
export function setupMocks(mocks: CommandsMocks) {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.storeDirectories.length = 0
    mocks.repositoryInfo.mockResolvedValue({ root: cwd, gitCommonDir, repositoryRoot: cwd })
    mocks.attached.list.mockResolvedValue([])
    mocks.store.list.mockResolvedValue([])
    mocks.projectUrls.mockResolvedValue(async () => undefined)
  })
}
