import type { Exec } from './cli.js'
import { basename, dirname } from 'node:path'

/** A Git repository with at least one worktree open in the workspace. */
export interface Repository {
  /** The Git directory all worktrees share. wt keeps its state in `wt/` below it. */
  commonDir: string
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

function repositoryName(commonDir: string, folder: string) {
  return basename(commonDir) === '.git'
    ? basename(dirname(commonDir))
    : basename(folder)
}

/** Finds the Git repository of each folder and groups the folders that share one. Folders outside Git are left out. */
export async function findRepositories(folders: readonly string[], exec: Exec): Promise<Repository[]> {
  const commonDirs = await Promise.all(folders.map(async folder => commonDirOf(folder, exec)))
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
