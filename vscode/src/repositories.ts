import type { Exec } from './cli.js'
import { realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'

/** A Git repository with at least one worktree open in the workspace. */
export interface Repository {
  /** The Git directory all worktrees share. wt keeps its state in `wt/` below it. */
  commonDir: string
  /** `commonDir` with symbolic links resolved, as wt names the repository of a linked worktree. */
  realCommonDir: string
  /** The name shown when the workspace has several repositories. */
  name: string
  /** The workspace folder `wt` runs in for this repository. */
  cwd: string
  /** The workspace folders that belong to this repository. */
  folders: string[]
}

async function commonDirOf(folder: string, exec: Exec) {
  try {
    const { stdout } = await exec('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], folder)
    return stdout.trim() || undefined
  }
  catch {
    return undefined
  }
}

/** The name of a repository: the folder of its main checkout, or of a bare repository the folder it was found in. */
export function repositoryName(commonDir: string, folder: string) {
  return basename(commonDir) === '.git'
    ? basename(dirname(commonDir))
    : basename(folder)
}

/** Finds the Git repository of each folder and groups the folders that share one. Folders outside Git are left out. */
export async function findRepositories(folders: readonly string[], exec: Exec): Promise<Repository[]> {
  const commonDirs = await Promise.all(folders.map(async folder => commonDirOf(folder, exec)))
  const realCommonDirs = await Promise.all(commonDirs.map(async commonDir => commonDir === undefined
    ? undefined
    : realpath(commonDir).catch(() => commonDir)))
  const repositories = new Map<string, Repository>()
  folders.forEach((folder, index) => {
    const commonDir = commonDirs[index]
    if (commonDir === undefined)
      return
    const repository = repositories.get(commonDir)
    if (repository) {
      repository.folders.push(folder)
    }
    else {
      repositories.set(commonDir, {
        commonDir,
        realCommonDir: realCommonDirs[index] as string,
        name: repositoryName(commonDir, folder),
        cwd: folder,
        folders: [folder],
      })
    }
  })
  return [
    ...repositories.values(),
  ]
}

/** The main worktree of a repository, as `git worktree list` lists it first. */
export interface MainWorktree {
  path: string
  /** Whether the repository is bare, so that `path` is its Git directory and no checkout. */
  bare: boolean
}

/** Finds the main worktree of a repository, or undefined when Git fails. */
export async function findMainWorktree(repository: Repository, exec: Exec): Promise<MainWorktree | undefined> {
  try {
    const { stdout } = await exec('git', [
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ], repository.cwd)
    const [first, second] = stdout.split('\0')
    return first.startsWith('worktree ')
      ? {
          path: first.slice('worktree '.length),
          bare: second === 'bare',
        }
      : undefined
  }
  catch {
    return undefined
  }
}

/** The top level of the checkout that contains `folder`, or undefined when Git fails, such as in a bare repository. */
export async function findCheckoutRoot(folder: string, exec: Exec): Promise<string | undefined> {
  try {
    const { stdout } = await exec('git', ['rev-parse', '--show-toplevel'], folder)
    return stdout.trim() || undefined
  }
  catch {
    return undefined
  }
}
