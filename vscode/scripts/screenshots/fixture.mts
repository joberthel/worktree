/*
 * Sets up a throwaway repository with wt environments in every state that the
 * screenshots show, and removes it again. The source environment is the
 * Compose project `project`, and wt names the others after the repository and
 * the worktree, such as `wt-shop-1a2b3c4d-feature--checkout`.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Keeps the user's Git config, such as a global ignore of `.wt.yml`, out. */
export const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }

export interface Fixture {
  base: string
  repo: string
  worktrees: string
  project: string
}

const compose = `services:
  web:
    image: nginx:1.27-alpine
    stop_grace_period: 1s
    ports:
      - "80"
    labels:
      - dev.orbstack.domains=\${DOMAIN:-shop}.orb.local
  mailer:
    image: axllent/mailpit:v1.29
    stop_grace_period: 1s
    labels:
      - dev.orbstack.domains=mail.\${DOMAIN:-shop}.orb.local
      - dev.orbstack.http-port=8025
  database:
    image: postgres:17-alpine
    stop_grace_period: 1s
    environment:
      POSTGRES_PASSWORD: shop
    volumes:
      - db-data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "postgres"]
      interval: 2s
      retries: 30
  worker:
    image: alpine:3.20
    stop_grace_period: 1s
    command: ["sleep", "infinity"]
    volumes:
      - uploads:/uploads
volumes:
  db-data:
  uploads:
`

// The hooks print a few steps and take a while, so that the progress
// notification has something to show.
const config = `worktrees:
  directory: ../shop-worktrees
copy:
  - .env
hooks:
  worktree:
    before_create:
      script: |
        set -eu
        if [ "$WORKTREE_ORIGINAL_NAME" = spike/search ]; then
          echo "SEARCH_URL is missing in .env" >&2
          exit 1
        fi
        echo "DOMAIN=$WORKTREE_NAME.shop" >> .env
    after_create: scripts/setup.sh
`

const setup = `#!/bin/sh
set -eu
echo "Waiting for the database"
sleep \${SETUP_DELAY:-1}
echo "Running migrations"
sleep \${SETUP_DELAY:-1}
echo "Warming up the cache"
sleep \${SETUP_DELAY:-1}
`

export async function run(binary: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = gitEnv) {
  const { stdout } = await execFileAsync(binary, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  return stdout.trim()
}

async function writeRepository(repo: string) {
  await mkdir(join(repo, 'scripts'), { recursive: true })
  await writeFile(join(repo, 'compose.yml'), compose)
  await writeFile(join(repo, '.wt.yml'), config)
  await writeFile(join(repo, '.env'), 'APP_ENV=dev\n')
  await writeFile(join(repo, '.gitignore'), '.env\n')
  await writeFile(join(repo, 'README.md'), '# Shop\n\nA demo shop for the screenshots of wt.\n')
  await writeFile(join(repo, 'scripts', 'setup.sh'), setup)
  await chmod(join(repo, 'scripts', 'setup.sh'), 0o755)
  await run('git', ['init', '-b', 'main'], repo)
  await run('git', ['config', 'user.email', 'shop@example.test'], repo)
  await run('git', ['config', 'user.name', 'Shop'], repo)
  await run('git', ['add', '-f', '.'], repo)
  await run('git', ['reset', '--', '.env'], repo)
  await run('git', ['commit', '-m', 'Initial commit'], repo)
  await run('git', ['branch', 'feature/payment-providers'], repo)
}

async function wt(fixture: Fixture, args: string[]) {
  return run('wt', args, fixture.repo, { ...gitEnv, NO_COLOR: '1', SETUP_DELAY: '0' })
}

/**
 * Makes the repository `shop` with a running source environment and these
 * environments:
 *
 * - `feature/checkout`, running: the one the screenshots open
 * - `review`, running, on the branch `feature/payment-providers`
 * - `fix/login-redirect`, stopped
 * - `spike/search`, failed in its `before_create` hook
 */
// A short and fixed path, because it shows in the hovers and dialogs, and the
// socket of VS Code in its profile needs a path below 104 characters.
const base = '/tmp/wt-demo'

function fixtureAt(directory: string): Fixture {
  return {
    base: directory,
    repo: join(directory, 'shop'),
    worktrees: join(directory, 'shop-worktrees'),
    project: 'wt-demo-shop',
  }
}

export async function createFixture(): Promise<Fixture> {
  const fixture = fixtureAt(base)
  if (existsSync(base)) {
    console.warn(`Removing what an earlier run left in ${base}`)
    await removeFixture(fixture)
  }
  await mkdir(base)
  await writeRepository(fixture.repo)
  await run('docker', [
    'compose',
    '-p',
    fixture.project,
    'up',
    '-d',
    '--wait',
  ], fixture.repo)
  await wt(fixture, ['create', 'feature/checkout'])
  await wt(fixture, [
    'create',
    'review',
    '--branch',
    'feature/payment-providers',
  ])
  await wt(fixture, ['create', 'fix/login-redirect'])
  await wt(fixture, ['stop', 'fix/login-redirect'])
  await wt(fixture, ['create', 'spike/search']).catch(() => undefined)
  return fixture
}

/** Removes every environment of the fixture, its source project, and its files. */
export async function removeFixture(fixture: Fixture) {
  const listed = existsSync(fixture.repo)
    ? await wt(fixture, ['ls', '--format', 'json']).catch(() => '[]')
    : '[]'
  const environments = JSON.parse(listed) as { name: string }[]
  for (const { name } of environments)
    await wt(fixture, ['rm', '--force', name]).catch(error => console.warn(`wt rm ${name}:`, error))
  await run('docker', [
    'compose',
    '-p',
    fixture.project,
    'down',
    '--volumes',
  ], fixture.base)
    .catch(error => console.warn('docker compose down:', error))
  await rm(fixture.base, { recursive: true, force: true })
}
