import { execFile, execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const executable = resolve('dist/cli.js')

function installed(command: string) {
  try {
    execFileSync(command, ['--version'], { stdio: 'ignore' })
    return true
  }
  catch {
    return false
  }
}

let base: string
let repository: string
let env: NodeJS.ProcessEnv

async function writeState(name: string, branch: string) {
  await writeFile(join(repository, '.git', 'wt', `${encodeURIComponent(name)}.json`), JSON.stringify({
    schemaVersion: 1,
    repositoryId: 'test',
    name,
    path: `/worktrees/${name}`,
    branch,
    sourceWorktreePath: '/source',
    sourceProject: 'test',
    composeFiles: [],
    overridePath: '/source/override.yml',
    projectName: `wt-test-${name}`,
    volumes: {},
    status: 'ready',
  }))
}

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'wt-completion-')))
  repository = join(base, 'apps', 'shop')
  await mkdir(join(repository, '.git', 'wt'), { recursive: true })
  await execFileAsync('git', ['init', '-q', '-b', 'main', repository])
  await writeState('feature/login', 'feature/login')
  await writeState('review', '')
  const bin = join(base, 'bin')
  await mkdir(bin)
  await writeFile(join(bin, 'wt'), `#!/bin/sh\nexec "${process.execPath}" "${executable}" "$@"\n`)
  await chmod(join(bin, 'wt'), 0o755)
  env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: '/dev/null' }
})

afterAll(async () => {
  await rm(base, { recursive: true, force: true })
})

/** Calls the completion function the way the shell does on Tab and prints one line per case. */
const bashProbe = `eval "$(wt completion bash)"
t() { COMP_WORDS=("$@"); COMP_CWORD=$(( $# - 1 )); COMPREPLY=(); _wt; (IFS=,; echo "\${COMPREPLY[*]}"); }
t wt re
t wt info ''
t wt docker review ''
t wt -w apps/shop info fe
`

const zshProbe = `compdef() { : }
_describe() { print -r -- "\${(j:,:)\${(P)4}}" }
_directories() { print directories }
source <(wt completion zsh)
t() { words=(wt "$@"); CURRENT=$#words; _wt }
t info ''
t -w apps/shop info ''
t -w ''
`

describe('shell completion', () => {
  it.each(['/bin/bash', 'bash'])('completes commands and environment names in %s', async (shell) => {
    const { stdout } = await execFileAsync(shell, ['-c', bashProbe], { cwd: repository, env })
    expect(stdout.split('\n')).toEqual([
      'restart,reset',
      'feature/login,review',
      '--',
      '',
      '',
    ])
    const fromParent = await execFileAsync(shell, ['-c', bashProbe], { cwd: base, env })
    expect(fromParent.stdout.split('\n')[3]).toBe('feature/login')
  })

  it.skipIf(!installed('zsh'))('completes environment names with their branches in zsh', async () => {
    const { stdout } = await execFileAsync('zsh', ['-f', '-c', zshProbe], { cwd: base, env })
    // Outside a repository, the first case offers nothing and prints nothing.
    expect(stdout.split('\n')).toEqual([
      'feature/login:feature/login,review:(detached)',
      'directories',
      '',
    ])
  })
})
