import { execFile, execFileSync } from 'node:child_process'
import { access, chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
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

async function git(args: string[], cwd: string) {
  await execFileAsync('git', args, { cwd, env })
}

/** Adds a Git worktree with the state of a managed worktree, but without a Compose project. */
async function addWorktree(name: string, directory: string) {
  const path = join(base, 'worktrees', directory)
  await git([
    'worktree',
    'add',
    '-q',
    '-b',
    name,
    path,
  ], repository)
  await writeFile(join(repository, '.git', 'wt', `${encodeURIComponent(name)}.json`), JSON.stringify({
    schemaVersion: 1,
    repositoryId: 'test',
    name,
    path,
    branch: name,
    sourceWorktreePath: repository,
    sourceProject: 'test',
    composeFiles: [],
    overridePath: join(repository, '.git', 'wt', `${directory}.compose.yml`),
    projectName: `wt-test-${directory}`,
    volumes: {},
    status: 'ready',
  }))
}

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'wt-path-')))
  repository = join(base, 'apps', 'shop')
  const bin = join(base, 'bin')
  await mkdir(repository, { recursive: true })
  await mkdir(bin)
  await writeFile(join(bin, 'wt'), `#!/bin/sh\nexec "${process.execPath}" "${executable}" "$@"\n`)
  // Records every call, so the tests can show that wt path and wt cd never ask Docker.
  await writeFile(join(bin, 'docker'), `#!/bin/sh\necho "$@" >> "${join(base, 'docker-calls')}"\nexit 1\n`)
  await chmod(join(bin, 'wt'), 0o755)
  await chmod(join(bin, 'docker'), 0o755)
  env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    WT_FORMAT: '',
    WT_TEST_BASE: base,
  }
  await git(['init', '-q', '-b', 'main'], repository)
  await git([
    '-c',
    'user.name=wt',
    '-c',
    'user.email=wt@example.test',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'fixture',
  ], repository)
  await mkdir(join(repository, '.git', 'wt'))
  await addWorktree('feature/login', 'feature--login')
  await addWorktree('review', 'review')
  await mkdir(join(base, 'worktrees', 'feature--login', 'src'))
})

afterAll(async () => {
  await rm(base, { recursive: true, force: true })
})

async function wt(args: string[], cwd = repository) {
  return execFileAsync(process.execPath, [executable, ...args], { cwd, env })
}

async function askedDocker() {
  return access(join(base, 'docker-calls')).then(() => true, () => false)
}

describe('wt path', () => {
  it('prints the path of a named worktree or of the one that contains the current directory', async () => {
    const feature = join(base, 'worktrees', 'feature--login')
    expect((await wt(['path', 'feature/login'])).stdout).toBe(`${feature}\n`)
    expect((await wt(['path'], join(feature, 'src'))).stdout).toBe(`${feature}\n`)
    expect((await wt(['-w', 'apps/shop', 'path', 'review'], base)).stdout).toBe(`${join(base, 'worktrees', 'review')}\n`)
    expect(JSON.parse((await wt(['path', 'review', '--format', 'json'])).stdout)).toEqual({
      name: 'review',
      path: join(base, 'worktrees', 'review'),
    })
    expect(await askedDocker()).toBe(false)
  })

  it('fails like the other commands for an unknown name or outside a worktree', async () => {
    await expect(wt(['path', 'nope', '--format', 'json'])).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining('"code": "not_found"'),
    })
    await expect(wt(['path'])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('not inside a managed worktree'),
    })
  })
})

/**
 * Runs wt through the shell function from wt shell-init. After each case it
 * prints the exit status and the directory below the fixture, then returns to
 * the main checkout.
 */
function cdProbe(shell: string, options: string) {
  return `${options}
eval "$(wt shell-init ${basename(shell)})"
start=$PWD
check() { echo "$1:\${PWD#"$WT_TEST_BASE"}"; cd "$start"; }
wt cd feature/login; check $?
cd ../../worktrees/feature--login/src && wt cd; check $?
cd "$WT_TEST_BASE" && wt -w apps/shop cd review; check $?
wt cd nope; check $?
wt cd --help | sed -n 1p; wt cd -h >/dev/null; check $?
export WT_FORMAT=json; wt cd review; check $?; unset WT_FORMAT
wt --version >/dev/null; check $?
wt path nope 2>/dev/null; check $?
wt nope 2>/dev/null; check $?
`
}

async function expectCdProbe(shell: string, args: string[], options = '') {
  const { stdout, stderr } = await execFileAsync(shell, [
    ...args,
    '-c',
    cdProbe(shell, options),
  ], { cwd: repository, env })
  expect(stdout.split('\n')).toEqual([
    '0:/worktrees/feature--login',
    '0:/worktrees/feature--login',
    '0:/worktrees/review',
    '1:/apps/shop',
    'Usage: wt cd [name]',
    '0:/apps/shop',
    '0:/worktrees/review',
    '0:/apps/shop',
    '1:/apps/shop',
    '2:/apps/shop',
    '',
  ])
  expect(stderr).toContain('No managed worktree named nope')
  expect(await askedDocker()).toBe(false)
}

/** Completes wt in bash with the shell function loaded, which the completion script then calls. */
const bashCompletionProbe = `eval "$(wt completion bash)"
eval "$(wt shell-init bash)"
t() { COMP_WORDS=("$@"); COMP_CWORD=$(( $# - 1 )); COMPREPLY=(); _wt; (IFS=,; echo "\${COMPREPLY[*]}"); }
t wt cd ''
t wt path re
t wt shell-init ''
`

const zshCompletionProbe = `compdef() { : }
_describe() { print -r -- "\${(j:,:)\${(P)4}}" }
source <(wt completion zsh)
eval "$(wt shell-init zsh)"
t() { words=(wt "$@"); CURRENT=$#words; _wt }
t cd ''
t path ''
t shell-init ''
`

describe('wt cd through the shell function', () => {
  it.each([
    ['/bin/bash', ''],
    ['/bin/bash', 'set -u'],
    ['bash', 'set -u'],
  ])('changes to the worktree and keeps the exit status of wt in %s %s', async (shell, options) => {
    await expectCdProbe(shell, [], options)
  })

  it.skipIf(!installed('zsh')).each([
    '',
    'setopt ksh_arrays no_unset sh_word_split',
  ])('changes to the worktree and keeps the exit status of wt in zsh %s', async (options) => {
    await expectCdProbe('zsh', ['-f'], options)
  })

  it('completes worktree names for wt cd and wt path in bash', async () => {
    const { stdout } = await execFileAsync('bash', ['-c', bashCompletionProbe], { cwd: repository, env })
    expect(stdout.split('\n')).toEqual([
      'feature/login,review',
      'review',
      'zsh,bash',
      '',
    ])
  })

  it.skipIf(!installed('zsh'))('completes worktree names for wt cd and wt path in zsh', async () => {
    const { stdout } = await execFileAsync('zsh', ['-f', '-c', zshCompletionProbe], { cwd: repository, env })
    expect(stdout.split('\n')).toEqual([
      'feature/login:feature/login,review:review',
      'feature/login:feature/login,review:review',
      'zsh,bash',
      '',
    ])
  })
})
