import type { Mock } from 'vitest'
import type { EnvironmentState } from '../../state/store.js'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { StateStore } from '../../state/store.js'

/** The Git and Docker functions each test file replaces, so no daemon is needed. */
export interface CreateMocks {
  git: Mock
  repositoryInfo: Mock
  refExists: Mock
  resolveExistingBranch: Mock
  discoverComposeSource: Mock
  resolveSourceVolumes: Mock
  prepareVolumeCopy: Mock
  cloneNamedVolumes: Mock
  runCompose: Mock
}

export interface CreateFixture {
  base: string
  root: string
  common: string
  target: string
  store: StateStore
}

/**
 * Creates a source checkout in a temporary directory, with a running Compose
 * project, and gives the mocks working defaults. The new worktree `topic`
 * goes to `target`.
 */
export async function createFixture(mocks: CreateMocks): Promise<CreateFixture> {
  vi.resetAllMocks()
  const base = await realpath(await mkdtemp(join(tmpdir(), 'wt-create-')))
  const root = join(base, 'main')
  const common = join(root, '.git')
  await mkdir(common, { recursive: true })
  mocks.repositoryInfo.mockResolvedValue({ root, gitCommonDir: common, repositoryRoot: root })
  mocks.discoverComposeSource.mockResolvedValue({
    files: [
      join(root, 'compose.yml'),
    ],
    project: 'source',
    workingDir: root,
  })
  mocks.resolveSourceVolumes.mockResolvedValue({})
  mocks.cloneNamedVolumes.mockResolvedValue({})
  mocks.git.mockResolvedValue('')
  return {
    base,
    root,
    common,
    target: join(base, 'worktrees', 'topic'),
    store: new StateStore(common),
  }
}

export async function removeFixture({ base }: CreateFixture) {
  await rm(base, { recursive: true, force: true })
}

/** Answers `git worktree add` by creating the target directory, like Git does. */
export function checkOutOnAdd(mocks: CreateMocks) {
  mocks.git.mockImplementation(async (args: string[]) => {
    if (args[0] === 'worktree' && args[1] === 'add')
      await mkdir(args.at(-2)!, { recursive: true })
    return ''
  })
}

/** A ready environment of another worktree in the fixture's repository. */
export function managed({ base, root, common }: CreateFixture, state: Partial<EnvironmentState>): EnvironmentState {
  return {
    schemaVersion: 1,
    repositoryId: 'other',
    name: 'other',
    path: join(base, 'elsewhere'),
    branch: 'other',
    sourceWorktreePath: root,
    sourceProject: 'source',
    composeFiles: [],
    overridePath: join(common, 'wt', 'other.compose.yml'),
    projectName: 'wt-other',
    volumes: {},
    status: 'ready',
    ...state,
  }
}
