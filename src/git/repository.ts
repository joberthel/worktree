import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, encoding: 'utf8' })
  return stdout.trim()
}

export async function repositoryInfo(cwd: string) {
  const root = await git(['rev-parse', '--show-toplevel'], cwd)
  const common = await git(['rev-parse', '--git-common-dir'], cwd)
  const gitCommonDir = isAbsolute(common)
    ? await realpath(common)
    : await realpath(resolve(cwd, common))
  return {
    root,
    gitCommonDir,
    repositoryRoot: dirname(gitCommonDir),
  }
}

async function refExists(ref: string, cwd: string) {
  return git(['show-ref', '--verify', '--quiet', ref], cwd).then(() => true, () => false)
}

interface RemoteBranch { remote: string, branch: string }

async function remoteHasBranch({ remote, branch }: RemoteBranch, cwd: string) {
  // Unreachable remotes count as not having the branch; never wait for credentials.
  return execFileAsync('git', [
    'ls-remote',
    '--exit-code',
    '--heads',
    remote,
    `refs/heads/${branch}`,
  ], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).then(() => true, () => false)
}

/**
 * Fetches one branch so its remote-tracking ref exists. Clones restricted to
 * certain branches get the branch added to their fetch configuration, and
 * shallow clones stay shallow.
 */
async function fetchRemoteBranch({ remote, branch }: RemoteBranch, cwd: string) {
  const tracked = `refs/remotes/${remote}/${branch}`
  const refspecs = (await git(['config', '--get-all', `remote.${remote}.fetch`], cwd).catch(() => '')).split('\n')
  if (!refspecs.some(refspec => refspec.endsWith(`refs/heads/*:refs/remotes/${remote}/*`))) {
    await git([
      'remote',
      'set-branches',
      '--add',
      remote,
      branch,
    ], cwd)
  }
  const shallow = await git(['rev-parse', '--is-shallow-repository'], cwd) === 'true'
  await git([
    'fetch',
    ...(shallow
      ? ['--depth=1']
      : []),
    remote,
    `+refs/heads/${branch}:${tracked}`,
  ], cwd)
}

export interface ExistingBranch {
  /** Local branch name the worktree checks out. */
  branch: string
  /** Remote-tracking ref to create the local branch from when it does not exist yet. */
  track?: string
}

/**
 * Resolves the value of `--branch` to a local branch. Accepts a local branch,
 * a remote branch such as `origin/feature`, or a bare name that exists on
 * exactly one remote. Branches that are not fetched yet are looked up on the
 * remotes and fetched.
 */
export async function resolveExistingBranch(name: string, cwd: string): Promise<ExistingBranch> {
  if (await refExists(`refs/heads/${name}`, cwd))
    return { branch: name }
  const remotes = (await git(['remote'], cwd)).split('\n').filter(Boolean)
  const explicit = remotes.filter(remote => name.startsWith(`${remote}/`)).map(remote => ({
    remote,
    branch: name.slice(remote.length + 1),
  }))
  const bare = remotes.map(remote => ({ remote, branch: name }))
  const lookups = [
    {
      fetch: false,
      exists: async (candidate: RemoteBranch) => refExists(`refs/remotes/${candidate.remote}/${candidate.branch}`, cwd),
    },
    {
      fetch: true,
      exists: async (candidate: RemoteBranch) => remoteHasBranch(candidate, cwd),
    },
  ]
  for (const { fetch, exists } of lookups) {
    for (const candidates of [explicit, bare]) {
      const found: RemoteBranch[] = []
      for (const candidate of candidates) {
        if (await exists(candidate))
          found.push(candidate)
      }
      if (found.length > 1)
        throw new Error(`Branch ${name} exists on several remotes; use --branch with one of ${found.map(item => `${item.remote}/${item.branch}`).join(', ')}.`)
      if (found.length === 1) {
        const [{ remote, branch }] = found
        if (fetch)
          await fetchRemoteBranch(found[0], cwd)
        return await refExists(`refs/heads/${branch}`, cwd)
          ? { branch }
          : { branch, track: `${remote}/${branch}` }
      }
    }
  }
  throw new Error(`Branch ${name} was not found locally or on a reachable remote.`)
}

export function resolveWorktreeDirectory(directory: string, repositoryRoot: string): string {
  return resolve(repositoryRoot, directory)
}
