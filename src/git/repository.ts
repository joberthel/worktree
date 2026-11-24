import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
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

export function resolveWorktreeDirectory(directory: string, repositoryRoot: string): string {
  return resolve(repositoryRoot, directory)
}
