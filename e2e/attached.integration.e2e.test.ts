import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const enabled = process.env.WT_DOCKER_INTEGRATION === '1' || process.env.WT_ORBSTACK_INTEGRATION === '1'
const cli = resolve('dist/cli.js')
let base: string
let host: string
let plugin: string
let hostProject: string

async function command(binary: string, args: string[], cwd: string) {
  return (await execFileAsync(binary, args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })).stdout.trim()
}

async function wt(args: string[], cwd = plugin) {
  return command(process.execPath, [cli, ...args], cwd)
}

async function initRepository(path: string) {
  await command('git', ['init', '-b', 'main'], path)
  await command('git', ['config', 'user.email', 'wt-integration@example.test'], path)
  await command('git', ['config', 'user.name', 'wt integration'], path)
  await command('git', ['add', '.'], path)
  await command('git', ['commit', '-m', 'fixture'], path)
}

async function createFixture() {
  base = await realpath(await mkdtemp(join(tmpdir(), 'wt-attached-')))
  host = join(base, 'host')
  plugin = join(host, 'plugins', 'demo')
  hostProject = `wt-it-${basename(base).replace(/[^a-z0-9-]/gi, '-').toLowerCase()}`
  await mkdir(plugin, { recursive: true })
  await writeFile(join(host, '.gitignore'), 'plugins/\nruntime/\n')
  await writeFile(join(host, 'compose.yml'), 'services:\n  app:\n    image: alpine:3.20\n    stop_grace_period: 1s\n    command: ["sleep", "3600"]\n    volumes:\n      - .:/srv\n      - data:/data\nvolumes:\n  data:\n')
  await initRepository(host)
  await writeFile(join(host, '.wt.yml'), `worktrees:\n  directory: ../worktrees\nhooks:\n  worktree:\n    after_create:\n      script: |\n        set -eu\n        docker compose exec -T app test -f /srv/plugins/demo/plugin.txt\n        mkdir -p runtime\n        printf '%s' "$WORKTREE_BRANCH" > runtime/host-after\n`)

  await writeFile(join(plugin, '.gitignore'), 'local.env\nseen\n')
  await writeFile(join(plugin, 'plugin.txt'), 'plugin source\n')
  await initRepository(plugin)
  await writeFile(join(plugin, 'local.env'), 'copied\n')
  await writeFile(join(plugin, '.wt.yml'), `host:\n  path: ../..\ncopy:\n  - local.env\nhooks:\n  worktree:\n    after_create:\n      script: |\n        set -eu\n        test -f "$HOST_WORKTREE_PATH/runtime/host-after"\n        test "$COMPOSE_PROJECT_NAME" = "$WORKTREE_COMPOSE_PROJECT_NAME"\n        docker compose exec -T app cat /srv/plugins/demo/plugin.txt > seen\n        printf '%s %s' "$WORKTREE_BRANCH" "$HOST_WORKTREE_NAME" >> seen\n`)
  await command('docker', [
    'compose',
    '-p',
    hostProject,
    '-f',
    join(host, 'compose.yml'),
    'up',
    '-d',
  ], host)
}

describe.skipIf(!enabled)('attached worktree integration', () => {
  beforeAll(createFixture, 180_000)

  afterAll(async () => {
    if (!base)
      return
    await wt(['rm', 'feat/x', '--force']).catch(() => undefined)
    await command('docker', [
      'compose',
      '-p',
      hostProject,
      '-f',
      join(host, 'compose.yml'),
      'down',
      '--volumes',
    ], host).catch(() => undefined)
    await rm(base, { recursive: true, force: true }).catch(() => undefined)
  }, 120_000)

  it('creates a plugin worktree inside a detached host environment and removes both', async () => {
    await wt(['create', 'feat/x'])
    const hostWorktree = join(base, 'worktrees', 'demo--feat--x')
    const pluginWorktree = join(hostWorktree, 'plugins', 'demo')
    expect(await command('git', ['rev-parse', '--abbrev-ref', 'HEAD'], hostWorktree)).toBe('HEAD')
    expect(await command('git', ['branch', '--list'], host)).toBe('* main')
    expect(await command('git', ['rev-parse', '--abbrev-ref', 'HEAD'], pluginWorktree)).toBe('feat/x')
    expect(await readFile(join(pluginWorktree, 'local.env'), 'utf8')).toBe('copied\n')
    expect(await readFile(join(hostWorktree, 'runtime', 'host-after'), 'utf8')).toBe('')
    expect(await readFile(join(pluginWorktree, 'seen'), 'utf8')).toBe('plugin source\nfeat/x demo--feat--x')
    expect(await wt(['path', 'feat/x'])).toBe(pluginWorktree)
    expect(await wt(['path'], pluginWorktree)).toBe(pluginWorktree)
    expect(await wt(['path', 'demo/feat/x'], host)).toBe(hostWorktree)
    expect(JSON.parse(await wt(['info', '--main', '--format', 'json'], pluginWorktree))).toMatchObject({
      path: plugin,
      branch: 'main',
      projectDirectory: host,
      projectName: hostProject,
      configFiles: [
        join(host, 'compose.yml'),
      ],
      dockerStatus: 'running',
      containers: [
        expect.objectContaining({ service: 'app', state: 'running' }),
      ],
    })

    expect(await wt(['ls'])).toMatch(/feat\/x\s+feat\/x\s+\S+ running/)
    expect(await wt(['info', 'feat/x'])).toContain(`Host      demo/feat/x (${hostWorktree})`)
    expect(await wt([
      'docker',
      '--',
      'exec',
      '-T',
      'app',
      'cat',
      '/srv/plugins/demo/plugin.txt',
    ], pluginWorktree)).toBe('plugin source')
    expect(await wt(['ls'], host)).toMatch(/demo\/feat\/x\s+\(detached\)/)
    const nested = {
      repository: plugin,
      gitCommonDir: join(plugin, '.git'),
      name: 'feat/x',
      path: pluginWorktree,
    }
    expect(JSON.parse(await wt(['ls', '--format', 'json'], host))).toEqual([
      expect.objectContaining({ name: 'demo/feat/x', nested }),
    ])
    expect(JSON.parse(await wt([
      'info',
      'demo/feat/x',
      '--format',
      'json',
    ], host))).toMatchObject({ host: null, nested })
    expect(JSON.parse(await wt([
      'start',
      'demo/feat/x',
      '--format',
      'json',
    ], host))).toMatchObject({ action: 'start', nested })
    const hostLink = {
      name: 'demo/feat/x',
      path: hostWorktree,
      repository: host,
      gitCommonDir: join(host, '.git'),
    }
    expect(JSON.parse(await wt(['info', 'feat/x', '--format', 'json']))).toMatchObject({ host: hostLink, nested: null })
    expect(JSON.parse(await wt(['ls', '--format', 'json']))).toEqual([
      expect.objectContaining({ name: 'feat/x', host: hostLink, nested: null }),
    ])
    await expect(wt(['rm', 'demo/feat/x', '--force'], host)).rejects.toThrow('Run wt rm feat/x from that repository')
    await expect(wt(['reset', 'demo/feat/x', '--force'], host)).rejects.toThrow('Run wt reset feat/x from that repository')

    await writeFile(join(pluginWorktree, 'work.txt'), 'in progress\n')
    await writeFile(join(plugin, 'local.env'), 'refreshed\n')
    expect(await wt(['reset', 'feat/x', '--force'])).toContain('Reset feat/x')
    expect(await readFile(join(pluginWorktree, 'local.env'), 'utf8')).toBe('refreshed\n')
    expect(await readFile(join(pluginWorktree, 'work.txt'), 'utf8')).toBe('in progress\n')

    await expect(wt(['rm', 'feat/x', '--force'], pluginWorktree)).rejects.toThrow('change directory')
    expect(await wt(['rm', 'feat/x', '--force'])).toContain('Removed feat/x')
    await expect(access(hostWorktree)).rejects.toThrow()
    expect(await command('git', ['branch', '--list', 'feat/x'], plugin)).toContain('feat/x')
    expect(await command('git', ['worktree', 'list'], plugin)).not.toContain(pluginWorktree)
    expect(await wt(['ls'])).toContain('No managed worktrees')
    expect(await wt(['ls'], host)).toContain('No managed worktrees')
  }, 240_000)
})
