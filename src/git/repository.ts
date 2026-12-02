import { AsyncLocalStorage } from 'node:async_hooks'
import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import process from 'node:process'
import { WtError } from '../errors.js'
import { checkInterrupted, run } from '../operations/process.js'
import { StateStore } from '../state/store.js'

type RepositoryInfo = Awaited<ReturnType<typeof locateRepository>>

/** Lookups of repositoryInfo by directory, kept while withRepositoryCache runs. */
const repositoryCache = new AsyncLocalStorage<Map<string, Promise<RepositoryInfo>>>()

const gitLocalVariables = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_OBJECT_DIRECTORY',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_GRAFT_FILE',
  'GIT_INDEX_FILE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE',
  'GIT_PREFIX',
  'GIT_INTERNAL_SUPER_PREFIX',
  'GIT_SHALLOW_FILE',
  'GIT_COMMON_DIR',
]

export function gitEnvironment() {
  const env = { ...process.env }
  for (const variable of gitLocalVariables)
    delete env[variable]
  return env
}

export async function git(args: string[], cwd: string): Promise<string> {
  try {
    return await run('git', args, cwd, {
      env: gitEnvironment(),
    })
  }
  finally {
    // Lookups from before a worktree was added or removed may be out of date.
    if (args[0] === 'worktree' && args[1] !== 'list')
      repositoryCache.getStore()?.clear()
  }
}

/** Local branches and remote-tracking branches, without the `<remote>/HEAD` aliases. */
export async function listBranches(cwd: string) {
  const refs = await git([
    'for-each-ref',
    '--format=%(refname)',
    'refs/heads',
    'refs/remotes',
  ], cwd)
  return refs.split('\n')
    .filter(ref => ref !== '' && !ref.endsWith('/HEAD'))
    .map(ref => ref.replace(/^refs\/(?:heads|remotes)\//, ''))
}

/**
 * Runs `operation` with its own cache of repositoryInfo, so that a command
 * asks Git about each directory once. Git commands that add or remove
 * worktrees clear the cache.
 */
export async function withRepositoryCache<T>(operation: () => Promise<T>) {
  return repositoryCache.run(new Map(), operation)
}

/**
 * The checkout that contains `cwd`, the Git directory its worktrees share,
 * and the main checkout. Inside withRepositoryCache, callers share one
 * lookup per directory; a failed lookup is not kept.
 */
export async function repositoryInfo(cwd: string): Promise<RepositoryInfo> {
  const cache = repositoryCache.getStore()
  if (cache === undefined)
    return locateRepository(cwd)
  let lookup = cache.get(cwd)
  if (lookup === undefined) {
    lookup = locateRepository(cwd).catch((error: unknown) => {
      cache.delete(cwd)
      throw error
    })
    cache.set(cwd, lookup)
  }
  return lookup
}

async function locateRepository(cwd: string) {
  const common = await git(['rev-parse', '--git-common-dir'], cwd).catch((error: unknown) => {
    if (error instanceof Error && /not a git repository/i.test(error.message))
      throw new WtError('not_a_repository', 'Run wt from a Git checkout or its repository directory.', { cause: error })
    throw error
  })
  const gitCommonDir = isAbsolute(common)
    ? await realpath(common)
    : await realpath(resolve(cwd, common))
  const worktrees = await git([
    'worktree',
    'list',
    '--porcelain',
    '-z',
  ], cwd)
  const [main, kind] = worktrees.split('\0')
  const root = await git(['rev-parse', '--show-toplevel'], cwd).then(async path => realpath(path), (error: unknown) => {
    if (kind === 'bare')
      return gitCommonDir
    throw error
  })
  return {
    root,
    gitCommonDir,
    repositoryRoot: kind === 'bare'
      ? dirname(gitCommonDir)
      : await mainCheckout(root, gitCommonDir, main.slice('worktree '.length)),
  }
}

async function mainCheckout(root: string, common: string, listedPath: string) {
  // Git derives the listed main path from the common directory, which exists.
  const listed = await realpath(listedPath)
  if (listed !== common)
    return listed

  // Git can list the metadata directory in place of a checkout with a .git file.
  const gitDir = await realpath(await git(['rev-parse', '--absolute-git-dir'], root))
  if (gitDir === common)
    return root
  const configured = await git([
    '--git-dir',
    common,
    'config',
    '--local',
    '--get',
    'core.worktree',
  ], root).catch(() => '')
  if (configured)
    return realpath(resolve(common, configured))

  // A separate Git directory may have no backlink to its original checkout.
  const states = await new StateStore(common).list()
  return states.find(state => state.repositoryRoot !== undefined)?.repositoryRoot ?? root
}

export async function refExists(ref: string, cwd: string) {
  return git(['show-ref', '--verify', '--quiet', ref], cwd).then(() => true, () => false)
}

interface RemoteBranch { remote: string, branch: string }

function remoteOptions() {
  return {
    timeout: 15000,
    env: {
      ...gitEnvironment(),
      GIT_TERMINAL_PROMPT: '0',
      GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? (process.env.GIT_SSH !== undefined
        ? undefined
        : 'ssh -oBatchMode=yes'),
    },
  }
}

async function remoteBranchTip({ remote, branch }: RemoteBranch, cwd: string) {
  try {
    const output = await run('git', [
      'ls-remote',
      '--exit-code',
      '--heads',
      remote,
      `refs/heads/${branch}`,
    ], cwd, remoteOptions())
    return output.split(/\s+/)[0]
  }
  catch {
    checkInterrupted()
  }
}

async function fetchRemoteBranch({ remote, branch }: RemoteBranch, tip: string, cwd: string) {
  const tracked = `refs/remotes/${remote}/${branch}`
  const refspecs = (await git(['config', '--get-all', `remote.${remote}.fetch`], cwd).catch(() => '')).split('\n')
  const shallow = await git(['rev-parse', '--is-shallow-repository'], cwd) === 'true'
  const tipPresent = await git(['cat-file', '-e', `${tip}^{commit}`], cwd).then(() => true, () => false)
  // Fetch the requested ref without moving shallow boundaries for other refs.
  // An unknown tip may require additional history, which Git negotiates normally.
  if (!shallow || !tipPresent) {
    await run('git', [
      'fetch',
      '--no-tags',
      remote,
      `+refs/heads/${branch}:${tracked}`,
    ], cwd, remoteOptions())
  }
  else {
    await git(['update-ref', tracked, tip], cwd)
  }
  if (!refspecs.some(refspec => refspec.endsWith(`refs/heads/*:refs/remotes/${remote}/*`) || refspec.endsWith(`refs/heads/${branch}:${tracked}`))) {
    await git([
      'remote',
      'set-branches',
      '--add',
      remote,
      branch,
    ], cwd)
  }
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
  for (const candidates of [explicit, bare]) {
    const matches = await Promise.all(candidates.map(async (candidate) => {
      const tracked = await refExists(`refs/remotes/${candidate.remote}/${candidate.branch}`, cwd)
      const tip = tracked
        ? undefined
        : await remoteBranchTip(candidate, cwd)
      return { candidate, tracked, tip }
    }))
    const found = matches.filter(match => match.tracked || match.tip !== undefined)
    if (found.length > 1)
      throw new WtError('branch_ambiguous', `Branch ${name} exists on several remotes; use --branch with one of ${found.map(({ candidate }) => `${candidate.remote}/${candidate.branch}`).join(', ')}.`)
    if (found.length === 1) {
      const [{ candidate, tip }] = found
      if (tip !== undefined)
        await fetchRemoteBranch(candidate, tip, cwd)
      return await refExists(`refs/heads/${candidate.branch}`, cwd)
        ? { branch: candidate.branch }
        : { branch: candidate.branch, track: `refs/remotes/${candidate.remote}/${candidate.branch}` }
    }
  }
  throw new WtError('branch_not_found', `Branch ${name} was not found locally or on a reachable remote.`)
}

export function resolveWorktreeDirectory(directory: string, repositoryRoot: string): string {
  return resolve(repositoryRoot, directory)
}
