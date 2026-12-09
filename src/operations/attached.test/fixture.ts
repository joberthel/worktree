import type { Mock } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { vi } from 'vitest'

const execFileAsync = promisify(execFile)

/** The Docker functions each test file replaces, so no daemon is needed. */
export interface AttachedMocks {
  discoverComposeSource: Mock
  resolveSourceVolumes: Mock
  cloneNamedVolumes: Mock
  runCompose: Mock
  docker: Mock
}

export interface AttachedFixture {
  base: string
  host: string
  plugin: string
  hostWorktree: string
  pluginWorktree: string
}

const gitVariables = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'wt',
  GIT_AUTHOR_EMAIL: 'wt@example.test',
  GIT_COMMITTER_NAME: 'wt',
  GIT_COMMITTER_EMAIL: 'wt@example.test',
}

export async function git(args: string[], cwd: string) {
  return (await execFileAsync('git', args, { cwd, encoding: 'utf8' })).stdout.trim()
}

const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')

export function setTTY(value: boolean) {
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value })
}

function restoreTTY() {
  if (ttyDescriptor)
    Object.defineProperty(process.stdin, 'isTTY', ttyDescriptor)
  else
    Reflect.deleteProperty(process.stdin, 'isTTY')
}

export async function initRepository(path: string) {
  await git(['init', '-q', '-b', 'main'], path)
  await git(['add', '.'], path)
  await git(['commit', '-q', '-m', 'fixture'], path)
}

const saved = { ...process.env }

/**
 * Creates a host repository with a nested plugin repository that attaches
 * to it, in a temporary directory, and gives the mocks working defaults.
 * The attached worktree `feat/x` goes to `pluginWorktree` inside the host
 * worktree `hostWorktree`.
 */
export async function createFixture(mocks: AttachedMocks): Promise<AttachedFixture> {
  vi.resetAllMocks()
  Object.assign(process.env, gitVariables)
  const base = await realpath(await mkdtemp(join(tmpdir(), 'wt-attached-')))
  const host = join(base, 'host')
  const plugin = join(host, 'plugins', 'demo')
  const hostWorktree = join(base, 'worktrees', 'demo--feat--x')
  const pluginWorktree = join(hostWorktree, 'plugins', 'demo')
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
  return {
    base,
    host,
    plugin,
    hostWorktree,
    pluginWorktree,
  }
}

export async function removeFixture({ base }: AttachedFixture) {
  process.env = { ...saved }
  restoreTTY()
  await rm(base, { recursive: true, force: true })
}
