import { execFile } from 'node:child_process'
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const enabled = process.env.WT_ORBSTACK_INTEGRATION === '1'
const cli = resolve('dist/cli.js')
let root: string
let worktrees: string
let sourceProject: string
let featurePath: string
let secondPath: string
let featureProject: string

async function command(binary: string, args: string[], cwd: string) {
  try {
    return (await execFileAsync(binary, args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })).stdout.trim()
  }
  catch (error) {
    const result = error as NodeJS.ErrnoException & { stdout?: string, stderr?: string }
    const detail = [result.stdout, result.stderr].filter(Boolean).join('\n')
    throw new Error(`${(error as Error).message}${detail
      ? `\n${detail}`
      : ''}`)
  }
}

async function wt(args: string[], cwd = root) {
  return command(process.execPath, [cli, ...args], cwd)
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

describe.skipIf(!enabled)('macOS OrbStack lifecycle integration', () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'wt-orbstack-repo-'))
    const suffix = basename(root).replace(/[^a-z0-9-]/gi, '-').toLowerCase()
    worktrees = join(tmpdir(), `${suffix}-worktrees`)
    sourceProject = `wt-it-${suffix}`
    featurePath = join(worktrees, 'feature')
    secondPath = join(worktrees, 'second')
    await writeFile(join(root, '.gitignore'), 'runtime/\nsource-after-*\n')
    await writeFile(join(root, '.env'), 'REQUIRE_BEFORE=no\n')
    await writeFile(join(root, '.wt.yml'), `worktrees:\n  directory: ../${basename(worktrees)}\ncopy:\n  - integration-data\n  - .env\n  - compose.override.yml\nhooks:\n  worktree:\n    before_create: ./scripts/before-start.sh\n    after_create: ./scripts/after-start.sh\n  source:\n    after_create:\n      script: |\n        set -eu\n        test -f "$WORKTREE_PATH/runtime/after"\n        docker compose exec -T app true\n        test "$COMPOSE_PROJECT_NAME" = "$SOURCE_COMPOSE_PROJECT_NAME"\n        printf '%s' "$WORKTREE_NAME" > "source-after-$WORKTREE_NAME"\n`)
    await writeFile(join(root, 'compose.yml'), `services:\n  app:\n    image: nginx:1.27-alpine\n    command: ["/bin/sh", "-c", 'if [ "$REQUIRE_BEFORE" = yes ]; then test -f /runtime/before; fi; exec nginx -g "daemon off;"']\n    environment:\n      REQUIRE_BEFORE: \${REQUIRE_BEFORE:-no}\n    volumes:\n      - dbdata:/data\n      - shared:/shared\n      - ./runtime:/runtime\n    ports:\n      - "80"\n  worker:\n    image: alpine:3.20\n    command: ["sh", "-c", "sleep 3600"]\n    volumes:\n      - shared:/shared\nvolumes:\n  dbdata:\n  shared:\n`)
    await writeFile(join(root, 'compose.override.yml'), `services:\n  app:\n    environment:\n      CONFIG_MARKER: source\n    labels:\n      - dev.orbstack.domains=app.TEST_DOMAIN.orb.local,de.TEST_DOMAIN.orb.local\n`)
    await writeFile(join(root, 'placeholder'), 'tracked')
    await mkdir(join(root, 'scripts'), { recursive: true })
    await mkdir(join(root, 'integration-data'), { recursive: true })
    await writeFile(join(root, 'integration-data', 'seed.txt'), 'copied file\n')
    const before = join(root, 'scripts', 'before-start.sh')
    const after = join(root, 'scripts', 'after-start.sh')
    await writeFile(before, `#!/bin/sh\nset -eu\nprintf 'before hook log\\n'\nmkdir -p runtime\nprintf before > runtime/before\nsed 's/REQUIRE_BEFORE=no/REQUIRE_BEFORE=yes/' .env > .env.tmp\nmv .env.tmp .env\nsed -i '' "s/TEST_DOMAIN/$WORKTREE_NAME/g; s/CONFIG_MARKER: .*/CONFIG_MARKER: $WORKTREE_NAME/" compose.override.yml\n`)
    await writeFile(after, `#!/bin/sh\nset -eu\ndocker ps --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" --filter status=running --format '{{.Names}}' | grep -q .\nprintf 'after hook log\\n'\nprintf after > runtime/after\n`)
    await chmod(before, 0o755)
    await chmod(after, 0o755)
    await command('git', ['init', '-b', 'main'], root)
    await command('git', ['config', 'user.email', 'wt-integration@example.test'], root)
    await command('git', ['config', 'user.name', 'wt integration'], root)
    await command('git', ['add', '.'], root)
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
    if (!root)
      return
    await wt(['rm', 'feat/foo', '--force']).catch(() => undefined)
    await wt(['rm', 'second', '--force']).catch(() => undefined)
    await wt(['rm', 'feature', '--force']).catch(() => undefined)
    if (sourceProject) {
      await command('docker', [
        'compose',
        '--project-directory',
        root,
        '-f',
        join(root, 'compose.yml'),
        '-f',
        join(root, 'compose.override.yml'),
        '-p',
        sourceProject,
        'down',
        '--volumes',
        '--remove-orphans',
      ], root).catch(() => undefined)
    }
    await rm(worktrees, { recursive: true, force: true }).catch(() => undefined)
    await rm(root, { recursive: true, force: true }).catch(() => undefined)
  }, 120_000)

  it('creates, inspects, shares, resets, routes, and removes isolated environments', async () => {
    let domainError: Error | undefined
    await wt(['create', 'feature'])
    const featureState = JSON.parse(await readFile(join(root, '.git', 'wt', 'feature.json'), 'utf8')) as { projectName: string }
    featureProject = featureState.projectName
    await wt(['info', 'feature'])
    const targetCompose = [
      'compose',
      '--project-directory',
      featurePath,
      '-f',
      join(root, 'compose.yml'),
      '-f',
      join(featurePath, 'compose.override.yml'),
      '-f',
      join(root, '.git', 'wt', 'feature.compose.yml'),
      '-p',
      featureProject,
    ]
    expect(await readFile(join(featurePath, 'integration-data', 'seed.txt'), 'utf8')).toBe('copied file\n')
    expect(await readFile(join(featurePath, 'runtime', 'before'), 'utf8')).toBe('before')
    expect(await readFile(join(featurePath, 'runtime', 'after'), 'utf8')).toBe('after')
    expect(await command('docker', [
      ...targetCompose,
      'exec',
      '-T',
      'app',
      'printenv',
      'CONFIG_MARKER',
    ], featurePath)).toBe('feature')
    const appContainer = await command('docker', [
      'ps',
      '-q',
      '--filter',
      `label=com.docker.compose.project=${featureProject}`,
      '--filter',
      'label=com.docker.compose.service=app',
    ], featurePath)
    expect(await command('docker', [
      'inspect',
      '--format',
      '{{ index .Config.Labels "dev.orbstack.domains" }}',
      appContainer,
    ], featurePath)).toBe('app.feature.orb.local,de.feature.orb.local')
    expect(await command('docker', [
      ...targetCompose,
      'exec',
      '-T',
      'app',
      'sh',
      '-c',
      'stat -c "%u:%g:%a" /data && stat -c "%u:%g:%a" /data/.hidden && cat /data/.hidden',
    ], featurePath)).toMatch(/123:456:750\s+123:456:640\s+source/)
    const targetShared = await command('docker', [
      ...targetCompose,
      'exec',
      '-T',
      'worker',
      'cat',
      '/shared/shared.txt',
    ], featurePath)
    expect(targetShared).toBe('shared-source')
    try {
      expect(await command('curl', [
        '--noproxy',
        '*',
        '--fail',
        '--show-error',
        '--max-time',
        '3',
        'http://app.feature.orb.local/',
      ], root)).toContain('Welcome to nginx!')
    }
    catch (error) {
      domainError = error as Error
    }

    await command('docker', [
      ...targetCompose,
      'exec',
      '-T',
      'app',
      'sh',
      '-c',
      'printf changed > /data/.hidden',
    ], featurePath)
    expect(await compose([
      'exec',
      '-T',
      'app',
      'cat',
      '/data/.hidden',
    ])).toBe('source')
    expect(await wt(['ls'])).toContain('feature')
    expect(await wt(['docker', 'feature', '--', 'ps'])).toContain('app')
    await wt(['stop', 'feature'])
    await wt(['start', 'feature'])

    await wt(['create', 'second', '--from', 'HEAD'], featurePath)
    expect(await readFile(join(secondPath, 'integration-data', 'seed.txt'), 'utf8')).toBe('copied file\n')
    const secondState = JSON.parse(await readFile(join(root, '.git', 'wt', 'second.json'), 'utf8')) as { projectName: string, overridePath: string }
    const secondCompose = [
      'compose',
      '--project-directory',
      secondPath,
      '-f',
      join(secondPath, 'compose.yml'),
      '-f',
      join(secondPath, 'compose.override.yml'),
      '-f',
      secondState.overridePath,
      '-p',
      secondState.projectName,
    ]
    expect(await command('docker', [
      ...secondCompose,
      'exec',
      '-T',
      'app',
      'printenv',
      'CONFIG_MARKER',
    ], secondPath)).toBe('second')
    await command('docker', [
      'compose',
      '--project-directory',
      root,
      '-f',
      join(root, 'compose.yml'),
      '-p',
      sourceProject,
      'exec',
      '-T',
      'app',
      'sh',
      '-c',
      'printf refreshed > /data/.hidden',
    ], root)
    expect(await compose([
      'exec',
      '-T',
      'app',
      'cat',
      '/data/.hidden',
    ])).toBe('refreshed')
    try {
      expect(await wt(['reset', 'feature', '--force'])).toContain('Reset feature')
    }
    catch (error) {
      const volumeState = JSON.parse(await readFile(join(root, '.git', 'wt', 'feature.json'), 'utf8')) as { volumes: Record<string, string> }
      const ids = await command('docker', [
        'ps',
        '-a',
        '--filter',
        `volume=${volumeState.volumes.dbdata}`,
        '--format',
        '{{.ID}} {{.Names}} {{.Labels}}',
      ], root).catch(() => '')
      throw new Error(`${(error as Error).message}\nContainers still using feature volume:\n${ids}`)
    }
    const resetValue = await command('docker', [
      ...targetCompose,
      'exec',
      '-T',
      'app',
      'cat',
      '/data/.hidden',
    ], featurePath)
    const resetState = JSON.parse(await readFile(join(root, '.git', 'wt', 'feature.json'), 'utf8')) as { sourceProject: string, volumes: Record<string, string> }
    const sourceContainers = await command('docker', [
      'ps',
      '-aq',
      '--filter',
      `label=com.docker.compose.project=${sourceProject}`,
    ], root)
    const sourceMounts = await Promise.all(sourceContainers.split(/\s+/).filter(Boolean).map(async id => JSON.parse(await command('docker', [
      'inspect',
      '--format',
      '{{json .Mounts}}',
      id,
    ], root)) as Array<{ Type: string, Name?: string, Destination: string }>))
    const mounts = sourceMounts.flat()
    const sourceVolume = mounts.find(mount => mount.Type === 'volume' && mount.Destination === '/data')?.Name
    const sourceValue = sourceVolume === undefined
      ? 'missing source volume'
      : await command('docker', [
          'run',
          '--rm',
          '-v',
          `${sourceVolume}:/data:ro`,
          'alpine:3.20',
          'cat',
          '/data/.hidden',
        ], root)
    expect(resetValue, `source project ${resetState.sourceProject}, source volume ${sourceVolume} has ${sourceValue}, feature volumes ${JSON.stringify(resetState.volumes)}`).toBe('refreshed')

    const mapping = JSON.parse(await readFile(join(root, '.git', 'wt', 'feature.json'), 'utf8')) as { volumes: Record<string, string>, projectName: string }
    expect(Object.keys(mapping.volumes).sort()).toEqual(['dbdata', 'shared'])
    await wt(['info', 'feature'])
    await wt(['rm', 'second', '--force'])
    await wt(['rm', 'feature', '--force'])
    await expect(command('docker', ['volume', 'inspect', Object.values(mapping.volumes)[0]], root)).rejects.toThrow()
    expect(await compose(['ps', '--status', 'running'])).toContain('app')
    if (domainError) {
      if (process.env.WT_ORBSTACK_REQUIRE_DOMAINS === '1')
        throw domainError
      process.stderr.write('OrbStack domain check could not resolve its host; set WT_ORBSTACK_REQUIRE_DOMAINS=1 to require this assertion.\n')
    }
  }, 240_000)

  it('uses flat slugs for slash-separated branch names and can restart and remove them', async () => {
    const worktreePath = join(worktrees, 'feat--foo')
    const createOutput = await wt(['create', 'feat/foo'])
    expect(createOutput).toContain('Container')
    expect(createOutput).toContain('after hook log')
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
    const appContainer = await command('docker', [
      'ps',
      '-q',
      '--filter',
      `label=com.docker.compose.project=${state.projectName}`,
      '--filter',
      'label=com.docker.compose.service=app',
    ], worktreePath)
    expect(await command('docker', [
      'inspect',
      '--format',
      '{{ index .Config.Labels "dev.orbstack.domains" }}',
      appContainer,
    ], worktreePath)).toBe('app.feat--foo.orb.local,de.feat--foo.orb.local')
    expect(await command('docker', [
      'compose',
      '--project-directory',
      worktreePath,
      '-f',
      join(worktreePath, 'compose.yml'),
      '-f',
      join(worktreePath, 'compose.override.yml'),
      '-f',
      join(root, '.git', 'wt', 'feat%2Ffoo.compose.yml'),
      '-p',
      state.projectName,
      'exec',
      '-T',
      'app',
      'printenv',
      'CONFIG_MARKER',
    ], worktreePath)).toBe('feat--foo')
    expect(await wt(['stop', 'feat/foo'])).toContain('Stopped feat/foo')
    expect(await wt(['start', 'feat/foo'])).toContain('Started feat/foo')
    expect(await wt(['rm', 'feat/foo', '--force'])).toContain('Removed feat/foo')
    await expect(readFile(join(root, '.git', 'wt', 'feat%2Ffoo.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  }, 180_000)
})
