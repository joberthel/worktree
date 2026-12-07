import { execFile, spawn } from 'node:child_process'
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const execFileAsync = promisify(execFile)
const enabled = process.env.WT_DOCKER_INTEGRATION === '1' || process.env.WT_ORBSTACK_INTEGRATION === '1'
const cli = resolve('dist/cli.js')
let base: string
let root: string
let worktrees: string
let sourceProject: string
let featurePath: string
let secondPath: string

async function command(binary: string, args: string[], cwd: string, env = process.env) {
  return (await execFileAsync(binary, args, {
    cwd,
    env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })).stdout.trim()
}

async function wt(args: string[], cwd = root, env = process.env) {
  return command(process.execPath, [cli, ...args], cwd, env)
}

async function compose(args: string[], cwd = root) {
  return command('docker', [
    'compose',
    '--project-directory',
    cwd,
    '-f',
    join(cwd, 'compose.yml'),
    '-f',
    join(cwd, 'compose.override.yml'),
    '-p',
    sourceProject,
    ...args,
  ], cwd)
}

async function composeExec(service: string, ...args: string[]) {
  return compose(['exec', '-T', service, ...args])
}

async function worktreeDocker(name: string, ...args: string[]) {
  return wt(['docker', name, '--', ...args])
}

async function featureData() {
  return worktreeDocker('feature', 'exec', '-T', 'app', 'cat', '/data/.hidden')
}

async function anonymousVolume(container: string) {
  return command('docker', [
    'inspect',
    '--format',
    '{{range .Mounts}}{{if eq .Destination "/anonymous"}}{{.Name}}{{end}}{{end}}',
    container,
  ], root)
}

/**
 * Streams the pause and unpause events of `containers` until `stop` is
 * called. A stream sees every event, while Docker keeps only the latest ones
 * for `docker events --since`.
 */
function watchPauses(containers: string[]) {
  const events = spawn('docker', [
    'events',
    '--format',
    '{{.Actor.ID}} {{.Action}}',
    '--filter',
    'event=pause',
    '--filter',
    'event=unpause',
    ...containers.flatMap(container => ['--filter', `container=${container}`]),
  ], {
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  let output = ''
  events.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk
  })
  return {
    actions: (container: string) => output.split('\n').filter(line => line.startsWith(container)).map(line => line.split(' ')[1]),
    stop: () => events.kill(),
  }
}

async function containerState(container: string) {
  return command('docker', [
    'inspect',
    '--format',
    '{{.State.Status}}',
    container,
  ], root)
}

async function checkResetRecovery() {
  const sourceAnonymous = await anonymousVolume(await compose(['ps', '-q', 'app']))
  await compose(['down'])
  await command('docker', ['volume', 'rm', sourceAnonymous], root)
  await wt(['reset', 'feature', '--force'])
  expect(await featureData()).toBe('refreshed')
  const copyFailure = wt(['reset', 'feature', '--force'], root, { ...process.env, WT_VOLUME_COPY_IMAGE: 'alpine:3.20' })
  await expect(copyFailure).rejects.toThrow('docker run failed')
  expect(JSON.parse(await wt(['info', 'feature', '--format', 'json']))).toMatchObject({ status: 'failed', step: null, startedAt: null })
  expect(await featureData()).toBe('refreshed')

  await compose(['down', '--volumes'])
  await expect(wt(['reset', 'feature', '--force'])).rejects.toThrow('missing volume data')
  expect(await featureData()).toBe('refreshed')
}

/**
 * Checks that wt info lists the containers of feature in the order of the
 * Compose files, with a one-off container after the numbered one of its
 * service, and that it reports the number of each container and whether it
 * is a one-off container. On OrbStack, it also checks that the service that
 * comes first in the files gives the main URL: app.feature.orb.local,
 * although admin.feature.orb.local has the same depth and sorts first.
 */
async function checkServiceOrder() {
  const services = async () => (JSON.parse(await wt(['info', 'feature', '--format', 'json'])) as { containers: { name: string, service: string, number: number | null, oneOff: boolean }[] }).containers
  expect((await services()).map(({ service }) => service)).toEqual(['worker', 'app', 'built', 'admin'])
  await worktreeDocker('feature', 'run', '-d', 'worker', 'sleep', '600')
  const containers = await services()
  expect(containers.map(({ service, number, oneOff }) => ({ service, number, oneOff }))).toEqual([
    { service: 'worker', number: 1, oneOff: false },
    { service: 'worker', number: null, oneOff: true },
    { service: 'app', number: 1, oneOff: false },
    { service: 'built', number: 1, oneOff: false },
    { service: 'admin', number: 1, oneOff: false },
  ])
  expect(containers[1].name).toMatch(/-worker-run-/)
  await command('docker', ['rm', '--force', containers[1].name], root)
  if (await command('docker', ['info', '--format', '{{.OperatingSystem}}'], root) === 'OrbStack') {
    const listed = JSON.parse(await wt(['ls', '--format', 'json'])) as { name: string, url: string | null }[]
    expect(listed.find(({ name }) => name === 'feature')?.url).toMatch(/^https?:\/\/app\.feature\.orb\.local$/)
  }
}

describe.skipIf(!enabled)('docker Compose lifecycle integration', () => {
  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'wt-docker-'))
    root = join(base, 'repo')
    await mkdir(root)
    const suffix = basename(base).replace(/[^a-z0-9-]/gi, '-').toLowerCase()
    const physicalWorktrees = join(base, 'physical-worktrees')
    await mkdir(physicalWorktrees)
    worktrees = join(base, 'worktrees')
    await symlink(physicalWorktrees, worktrees)
    sourceProject = `wt-it-${suffix}`
    featurePath = join(worktrees, 'feature')
    secondPath = join(worktrees, 'second')
    await writeFile(join(root, '.gitignore'), 'runtime/\nsource-after-*\n')
    await writeFile(join(root, '.env'), 'REQUIRE_BEFORE=no\n')
    await writeFile(join(root, '.wt.yml'), `worktrees:\n  directory: ../${basename(worktrees)}\ncopy:\n  - integration-data\n  - .env\n  - compose.override.yml\nhooks:\n  worktree:\n    before_create: ./scripts/before-start.sh\n    after_create: ./scripts/after-start.sh\n  source:\n    after_create:\n      script: |\n        set -eu\n        test -f "$WORKTREE_PATH/runtime/after"\n        if [ -n "$(docker compose ps -q app)" ]; then docker compose exec -T app true; fi\n        test "$COMPOSE_PROJECT_NAME" = "$SOURCE_COMPOSE_PROJECT_NAME"\n        printf '%s' "$WORKTREE_NAME" > "source-after-$WORKTREE_NAME"\n`)
    // The services are not in alphabetical order, so wt info shows the order of the files.
    await writeFile(join(root, 'compose.yml'), `services:\n  worker:\n    image: alpine:3.20\n    stop_grace_period: 1s\n    command: ["sleep", "3600"]\n    volumes:\n      - shared:/shared\n      - cache:/cache\n  app:\n    image: nginx:1.27-alpine\n    stop_grace_period: 1s\n    command: ["/bin/sh", "-c", 'if [ "$REQUIRE_BEFORE" = yes ]; then test -f /runtime/before; fi; exec nginx -g "daemon off;"']\n    environment:\n      REQUIRE_BEFORE: \${REQUIRE_BEFORE:-no}\n    volumes:\n      - dbdata:/data\n      - /anonymous\n      - shared:/shared\n      - ./runtime:/runtime\n    ports:\n      - "80"\n  built:\n    build: .\n    command: ["true"]\nvolumes:\n  dbdata:\n    driver: local\n  shared:\n  cache:\n`)
    // admin is first defined in the override, and its domain has the depth of app's.
    await writeFile(join(root, 'compose.override.yml'), `services:\n  app:\n    environment:\n      CONFIG_MARKER: source\n    labels:\n      - dev.orbstack.domains=app.TEST_DOMAIN.orb.local,de.TEST_DOMAIN.orb.local\n  admin:\n    image: alpine:3.20\n    stop_grace_period: 1s\n    command: ["sleep", "3600"]\n    labels:\n      - dev.orbstack.domains=admin.TEST_DOMAIN.orb.local\n`)
    await writeFile(join(root, 'Dockerfile'), 'FROM alpine:3.20\n')
    await mkdir(join(root, 'scripts'), { recursive: true })
    await mkdir(join(root, 'integration-data'), { recursive: true })
    await writeFile(join(root, 'integration-data', 'seed.txt'), 'copied file\n')
    const before = join(root, 'scripts', 'before-start.sh')
    const after = join(root, 'scripts', 'after-start.sh')
    await writeFile(before, `#!/bin/sh\nset -eu\nprintf 'before hook log\\n'\nmkdir -p runtime\nprintf before > runtime/before\nsed 's/REQUIRE_BEFORE=no/REQUIRE_BEFORE=yes/' .env > .env.tmp\nmv .env.tmp .env\nsed "s/TEST_DOMAIN/$WORKTREE_NAME/g; s/CONFIG_MARKER: .*/CONFIG_MARKER: $WORKTREE_NAME/" compose.override.yml > compose.override.tmp\nmv compose.override.tmp compose.override.yml\n`)
    await writeFile(after, `#!/bin/sh\nset -eu\ndocker ps --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" --filter status=running --format '{{.Names}}' | grep -q .\ntest "$(docker compose run --rm -T --no-deps app sh -c 'cat /data/.hidden')" != ""\nprintf 'after hook log\\n'\nprintf after > runtime/after\n`)
    await chmod(before, 0o755)
    await chmod(after, 0o755)
    await command('git', ['init', '-b', 'main'], root)
    await command('git', ['config', 'user.email', 'wt-integration@example.test'], root)
    await command('git', ['config', 'user.name', 'wt integration'], root)
    await command('git', ['add', '-f', '.'], root)
    await command('git', ['reset', '--', '.wt.yml'], root)
    await command('git', ['commit', '-m', 'fixture'], root)
    await compose(['up', '-d'])
    await compose([
      'exec',
      '-T',
      'app',
      'sh',
      '-c',
      'printf source > /data/.hidden; chmod 640 /data/.hidden; chown 123:456 /data/.hidden; chown 123:456 /data; chmod 750 /data; printf shared-source > /shared/shared.txt; chmod 604 /shared/shared.txt; chown 234:345 /shared/shared.txt',
    ])
  }, 180_000)

  afterAll(async () => {
    if (!base)
      return
    await wt(['rm', 'feat/foo', '--force']).catch(() => undefined)
    await wt(['rm', 'paused', '--force']).catch(() => undefined)
    await wt(['rm', 'second', '--force']).catch(() => undefined)
    await wt(['rm', 'feature', '--force']).catch(() => undefined)
    if (sourceProject) {
      await compose([
        'down',
        '--volumes',
        '--remove-orphans',
        '--rmi',
        'local',
      ]).catch(() => undefined)
    }
    await rm(base, { recursive: true, force: true }).catch(() => undefined)
  }, 120_000)

  it('creates, inspects, shares, resets, routes, and removes isolated environments', async () => {
    await composeExec('worker', 'sh', '-c', 'printf retained > /cache/marker')
    await compose(['rm', '--stop', '--force', 'worker'])
    await wt(['create', 'feature'])
    expect(JSON.parse(await wt(['ls', '--format', 'json']))).toContainEqual(expect.objectContaining({
      name: 'feature',
      status: 'ready',
      step: null,
      startedAt: null,
    }))
    expect(await wt(['path', 'feature'])).toBe(await realpath(featurePath))
    const main = JSON.parse(await wt(['info', '--main', '--format', 'json'], featurePath)) as { path: string, branch: string, projectDirectory: string, projectName: string, dockerStatus: string, containers: { service: string }[] }
    expect(main).toMatchObject({
      path: await realpath(root),
      branch: 'main',
      projectDirectory: await realpath(root),
      projectName: sourceProject,
      // The files the project was started with, so that docker compose up -d with them starts the same project.
      configFiles: [
        expect.stringMatching(/\/compose\.yml$/),
        expect.stringMatching(/\/compose\.override\.yml$/),
      ],
      dockerStatus: expect.stringMatching(/^running/),
      error: null,
    })
    // The order of the Compose files, with admin from the override last.
    expect(main.containers.map(({ service }) => service)).toEqual(['app', 'built', 'admin'])
    expect(await wt(['path'], join(featurePath, 'integration-data'))).toBe(await realpath(featurePath))
    expect(await readFile(join(featurePath, 'integration-data', 'seed.txt'), 'utf8')).toBe('copied file\n')
    expect(await readFile(join(featurePath, 'runtime', 'before'), 'utf8')).toBe('before')
    expect(await readFile(join(featurePath, 'runtime', 'after'), 'utf8')).toBe('after')
    expect(await worktreeDocker('feature', 'exec', '-T', 'app', 'printenv', 'CONFIG_MARKER')).toBe('feature')
    const metadata = await worktreeDocker('feature', 'exec', '-T', 'app', 'sh', '-c', 'stat -c "%u:%g:%a" /data && stat -c "%u:%g:%a" /data/.hidden && cat /data/.hidden')
    expect(metadata).toMatch(/123:456:750\s+123:456:640\s+source/)
    expect(await worktreeDocker('feature', 'exec', '-T', 'worker', 'cat', '/shared/shared.txt')).toBe('shared-source')
    expect(await worktreeDocker('feature', 'exec', '-T', 'worker', 'cat', '/cache/marker')).toBe('retained')
    await checkServiceOrder()
    if (process.env.WT_ORBSTACK_REQUIRE_DOMAINS === '1') {
      const html = await command('curl', [
        '--noproxy',
        '*',
        '--fail',
        '--show-error',
        '--max-time',
        '3',
        'http://app.feature.orb.local/',
      ], root)
      expect(html).toContain('Welcome to nginx!')
      const info = JSON.parse(await wt(['info', 'feature', '--format', 'json'])) as { projectName: string, containers: { service: string, hostname: string | null, urls: string[] }[] }
      expect(info.containers.find(({ service }) => service === 'app')).toMatchObject({
        hostname: `app.${info.projectName}.orb.local`,
        urls: [
          expect.stringMatching(/^https?:\/\/app\.feature\.orb\.local$/),
          expect.stringMatching(/^https?:\/\/de\.feature\.orb\.local$/),
        ],
      })
    }
    await worktreeDocker('feature', 'exec', '-T', 'app', 'sh', '-c', 'printf changed > /data/.hidden')
    expect(await composeExec('app', 'cat', '/data/.hidden')).toBe('source')
    expect(await wt(['ls'])).toContain('feature')
    await wt(['stop', 'feature'])
    await wt(['start', 'feature'])

    await wt(['create', 'second', '--from', 'HEAD'], featurePath)
    expect(await readFile(join(secondPath, 'integration-data', 'seed.txt'), 'utf8')).toBe('copied file\n')
    expect(await worktreeDocker('second', 'exec', '-T', 'app', 'printenv', 'CONFIG_MARKER')).toBe('second')
    expect(await worktreeDocker('second', 'exec', '-T', 'app', 'cat', '/data/.hidden')).toBe('changed')
    await composeExec('app', 'sh', '-c', 'printf refreshed > /data/.hidden')
    expect(await wt(['reset', 'feature', '--force'])).toContain('Reset feature')
    expect(await featureData()).toBe('refreshed')
    await wt(['reset', 'second', '--force'])
    expect(await worktreeDocker('second', 'exec', '-T', 'app', 'cat', '/data/.hidden')).toBe('refreshed')

    await checkResetRecovery()
    const anonymousName = await anonymousVolume(await worktreeDocker('feature', 'ps', '-q', 'app'))
    expect(anonymousName).not.toBe('')
    await compose(['up', '-d'])
    await composeExec('app', 'sh', '-c', 'printf source > /data/.hidden')
    const mapping = JSON.parse(await readFile(join(root, '.git', 'wt', 'feature.json'), 'utf8')) as { volumes: Record<string, string>, repositoryId: string }
    expect(Object.keys(mapping.volumes).sort()).toEqual(['cache', 'dbdata', 'shared'])
    expect(await wt(['info', 'feature'])).toContain('failed')
    const legacy = `${sourceProject}-unrecorded`
    await command('docker', [
      'volume',
      'create',
      '--label',
      `com.wt.repository=${mapping.repositoryId}`,
      '--label',
      'com.wt.worktree=feature',
      legacy,
    ], root)
    await wt(['rm', 'second', '--force'])
    await wt(['rm', 'feature', '--force'])
    await expect(command('docker', ['volume', 'inspect', anonymousName], root)).rejects.toThrow()
    expect(await command('docker', [
      'volume',
      'ls',
      '--filter',
      'label=com.wt.worktree=feature',
      '--filter',
      `label=com.wt.repository=${mapping.repositoryId}`,
      '--format',
      '{{.Name}}',
    ], root)).toBe('')
    expect(await compose(['ps', '--status', 'running'])).toContain('app')
  }, 240_000)

  it('reports a main checkout without a Compose project', async () => {
    const empty = join(base, 'empty')
    await mkdir(empty)
    await command('git', ['init', '-b', 'trunk'], empty)
    expect(JSON.parse(await wt(['info', '--main', '--format', 'json'], empty))).toEqual({
      path: await realpath(empty),
      branch: 'trunk',
      projectDirectory: await realpath(empty),
      projectName: null,
      configFiles: [],
      dockerStatus: 'missing',
      error: null,
      containers: [],
    })
  })

  it('uses flat slugs for slash-separated branch names and can restart and remove them', async () => {
    const worktreePath = join(worktrees, 'feat--foo')
    expect(await wt(['create', 'feat/foo'])).toContain('Created feat/foo')
    const state = JSON.parse(await readFile(join(root, '.git', 'wt', 'feat%2Ffoo.json'), 'utf8')) as {
      name: string
      branch: string
      path: string
      projectName: string
    }
    expect(state).toMatchObject({ name: 'feat/foo', branch: 'feat/foo' })
    expect(state.path).toBe(await realpath(worktreePath))
    expect(state.projectName).toMatch(/-feat--foo$/)
    await expect(access(join(worktrees, 'feat', 'foo'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(worktreePath, 'runtime', 'before'), 'utf8')).toBe('before')
    expect(await readFile(join(root, 'source-after-feat--foo'), 'utf8')).toBe('feat--foo')
    await expect(access(join(worktreePath, 'source-after-feat--foo'))).rejects.toMatchObject({ code: 'ENOENT' })
    const appContainer = await worktreeDocker('feat/foo', 'ps', '-q', 'app')
    expect(await command('docker', [
      'inspect',
      '--format',
      '{{ index .Config.Labels "dev.orbstack.domains" }}',
      appContainer,
    ], worktreePath)).toBe('app.feat--foo.orb.local,de.feat--foo.orb.local')
    expect(await worktreeDocker('feat/foo', 'exec', '-T', 'app', 'printenv', 'CONFIG_MARKER')).toBe('feat--foo')
    expect(await wt(['stop', 'feat/foo'])).toContain('Stopped feat/foo')
    expect(await wt(['start', 'feat/foo'])).toContain('Started feat/foo')
    const restarted = JSON.parse(await wt([
      'restart',
      'feat/foo',
      '--format',
      'json',
    ])) as { completed: boolean, containers: { service: string, ports: { containerPort: number, address: string }[] }[] }
    const published = restarted.containers.find(({ service }) => service === 'app')?.ports.find(({ containerPort }) => containerPort === 80)
    expect(published?.address).toMatch(/^localhost:\d+$/)
    expect(await command('curl', [
      '--silent',
      '--noproxy',
      '*',
      '--fail',
      '--show-error',
      '--max-time',
      '3',
      '--retry',
      '5',
      '--retry-connrefused',
      `http://${published?.address}/`,
    ], root)).toContain('Welcome to nginx!')
    await expect(wt(['rm', 'feat/foo', '--format', 'json'])).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining('"code": "confirmation_required"'),
    })
    const plan = JSON.parse(await wt([
      'rm',
      'feat/foo',
      '--dry-run',
      '--format',
      'json',
    ])) as { completed: boolean, dryRun: boolean, plan: { details: { label: string, value: string }[] } }
    expect(plan).toMatchObject({ completed: false, dryRun: true })
    expect(plan.plan.details).toContainEqual({ label: 'Directory', value: await realpath(worktreePath) })
    await access(worktreePath)
    expect(await wt(['rm', 'feat/foo', '--force'])).toContain('Removed feat/foo')
    await expect(readFile(join(root, '.git', 'wt', 'feat%2Ffoo.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  }, 180_000)

  it('pauses the running source containers that use the copied volumes and leaves paused ones alone', async () => {
    const config = await readFile(join(root, '.wt.yml'), 'utf8')
    await writeFile(join(root, '.wt.yml'), `${config}volumes:\n  pause_source: true\n`)
    const app = await compose(['ps', '-q', 'app'])
    const worker = await compose(['ps', '-q', 'worker'])
    const pauses = watchPauses([app, worker])
    try {
      await command('docker', ['pause', worker], root)
      await vi.waitFor(() => expect(pauses.actions(worker)).toEqual(['pause']), { timeout: 10_000 })
      // The source after_create hook runs docker compose exec in app, which fails while app is paused.
      await wt(['create', 'paused'])
      await vi.waitFor(() => expect(pauses.actions(app)).toEqual(['pause', 'unpause']), { timeout: 10_000 })
      expect(pauses.actions(worker)).toEqual(['pause'])
      expect(await containerState(worker)).toBe('paused')
      expect(await worktreeDocker('paused', 'exec', '-T', 'app', 'cat', '/data/.hidden')).toBe('source')

      await command('docker', ['unpause', worker], root)
      await wt(['reset', 'paused', '--force'])
      await vi.waitFor(() => expect(pauses.actions(worker)).toEqual(['pause', 'unpause', 'pause', 'unpause']), { timeout: 10_000 })
      expect(pauses.actions(app)).toEqual(['pause', 'unpause', 'pause', 'unpause'])
      expect(await containerState(app)).toBe('running')
      expect(await containerState(worker)).toBe('running')
      expect(await worktreeDocker('paused', 'exec', '-T', 'app', 'cat', '/data/.hidden')).toBe('source')
      await wt(['rm', 'paused', '--force'])
    }
    finally {
      pauses.stop()
      await writeFile(join(root, '.wt.yml'), config)
    }
  }, 240_000)
})
