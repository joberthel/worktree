import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetHooks, runCreateHook, runHook, startWithHooks, validateHook, validateSourceHooks, validateWorktreeHooks } from './hooks.js'

const run = vi.hoisted(() => vi.fn())
vi.mock('./process.js', async original => ({
  ...await original<typeof import('./process.js')>(),
  run,
}))

const directories: string[] = []
const environment = {
  name: 'feature/login',
  path: '/repo/feature',
  projectName: 'wt-repo-feature--login',
  sourceWorktreePath: '/repo/main',
  sourceProject: 'main-project',
  branch: 'topic',
  targetComposeFiles: ['/repo/feature/compose.yml'],
  sourceComposeFiles: ['/repo/main/compose.yml'],
  overridePath: '/repo/main/.git/wt/override.yml',
}
beforeEach(() => {
  run.mockReset()
})
afterEach(async () => {
  await Promise.all(directories.splice(0).map(async path => rm(path, { recursive: true, force: true })))
})

describe('startup hooks', () => {
  it('keeps only the worktree hooks for a reset', () => {
    const worktree = {
      after_create: { script: 'echo worktree' },
    }
    expect(resetHooks({
      worktree,
      source: { before_create: 'pull.sh' },
    })).toEqual({ worktree })
    expect(resetHooks({
      source: { after_create: 'notify.sh' },
    })).toEqual({})
  })

  it('validates executable path hooks and accepts inline scripts without a file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-hooks-'))
    directories.push(root)
    const scriptPath = join(root, 'start.sh')
    await writeFile(scriptPath, '#!/bin/sh\n')
    await chmod(scriptPath, 0o755)
    await expect(validateHook('start.sh', root)).resolves.toBeUndefined()
    await expect(validateHook({ script: 'echo inline' }, root)).resolves.toBeUndefined()
    await expect(validateHook('missing.sh', root)).rejects.toThrow('missing.sh is missing or not executable')
  })

  it('rejects a hook path that names a directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-hooks-'))
    directories.push(root)
    await mkdir(join(root, 'scripts'))
    const failure = validateHook('scripts', root, 'hooks.worktree.after_create')
    await expect(failure).rejects.toThrow(`hooks.worktree.after_create: scripts is missing or not executable in ${root}.`)
    await expect(failure).rejects.toMatchObject({
      cause: new Error('Expected an executable file.'),
    })
  })

  it('validates worktree path hooks in the directory chosen for each hook', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-worktree-hooks-'))
    directories.push(root)
    await mkdir(join(root, 'nested'))
    await writeFile(join(root, 'nested', 'after.sh'), '#!/bin/sh\n')
    await chmod(join(root, 'nested', 'after.sh'), 0o755)
    const hooks = {
      worktree: {
        before_create: { script: 'echo inline' },
        after_create: 'after.sh',
      },
    }
    await expect(validateWorktreeHooks({}, root)).resolves.toBeUndefined()
    await expect(validateWorktreeHooks(hooks, root)).rejects.toThrow('hooks.worktree.after_create: after.sh is missing or not executable')
    const directoryForPath = vi.fn(() => join(root, 'nested'))
    await expect(validateWorktreeHooks(hooks, root, directoryForPath)).resolves.toBeUndefined()
    expect(directoryForPath).toHaveBeenCalledExactlyOnceWith('after.sh')
  })

  it('runs path hooks directly and inline scripts through sh with the same environment', async () => {
    const env = { WORKTREE_NAME: 'feature' }
    run.mockResolvedValue('')
    await runHook('scripts/start.sh', '/repo/feature', env)
    expect(run).toHaveBeenNthCalledWith(1, resolve('/repo/feature', 'scripts/start.sh'), [], '/repo/feature', { env, onOutput: undefined })
    const script = 'set -eu\necho "$WORKTREE_NAME"'
    await runHook({ script }, '/repo/feature', env)
    expect(run).toHaveBeenNthCalledWith(2, '/bin/sh', ['-c', script], '/repo/feature', { env, onOutput: undefined })
  })

  it('captures hook output instead of inheriting the terminal when an observer is provided', async () => {
    const env = { WORKTREE_NAME: 'feature' }
    const onOutput = vi.fn()
    run.mockResolvedValue('logged')
    await runHook('scripts/before.sh', '/repo/feature', env, onOutput)
    expect(run).toHaveBeenCalledWith(resolve('/repo/feature', 'scripts/before.sh'), [], '/repo/feature', { env, onOutput })
    await runHook({ script: 'echo inline' }, '/repo/feature', env, onOutput)
    expect(run).toHaveBeenCalledWith('/bin/sh', ['-c', 'echo inline'], '/repo/feature', { env, onOutput })
  })

  it('validates source hooks against the source checkout', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-source-hooks-'))
    directories.push(root)
    await writeFile(join(root, 'notify.sh'), '#!/bin/sh\n')
    await chmod(join(root, 'notify.sh'), 0o755)
    await expect(validateSourceHooks({}, root)).resolves.toBeUndefined()
    await expect(validateSourceHooks({
      worktree: { before_create: 'missing.sh' },
      source: {},
    }, root)).resolves.toBeUndefined()
    await expect(validateSourceHooks({
      source: {
        before_create: 'notify.sh',
        after_create: { script: 'echo done' },
      },
    }, root)).resolves.toBeUndefined()
    await expect(validateSourceHooks({
      source: { after_create: 'missing.sh' },
    }, root)).rejects.toThrow('missing.sh is missing or not executable')
  })

  it('runs source hooks in the source checkout and worktree hooks in the worktree', async () => {
    const hooks = {
      worktree: {
        before_create: 'before.sh',
        after_create: { script: 'echo worktree after' },
      },
      source: {
        before_create: { script: 'echo source before' },
        after_create: 'scripts/source-after.sh',
      },
    }
    const events: Array<{ label: string, status: string }> = []
    run.mockResolvedValue('')
    const layer = { hooks, environment }
    await runCreateHook('source', 'before_create', layer, event => events.push(event))
    await runCreateHook('worktree', 'before_create', layer, event => events.push(event))
    await runCreateHook('worktree', 'after_create', layer)
    await runCreateHook('source', 'after_create', layer)
    expect(run.mock.calls.map(call => [call[0], call[1], call[2]])).toEqual([
      [
        '/bin/sh',
        ['-c', 'echo source before'],
        '/repo/main',
      ],
      [
        resolve('/repo/feature', 'before.sh'),
        [],
        '/repo/feature',
      ],
      [
        '/bin/sh',
        ['-c', 'echo worktree after'],
        '/repo/feature',
      ],
      [
        resolve('/repo/main', 'scripts/source-after.sh'),
        [],
        '/repo/main',
      ],
    ])
    expect(run.mock.calls[1][3].env.COMPOSE_FILE).toBe('/repo/feature/compose.yml:/repo/main/.git/wt/override.yml')
    expect(run.mock.calls[0][3].env.COMPOSE_FILE).toBe('/repo/main/compose.yml')
    const shared = {
      WORKTREE_ORIGINAL_NAME: 'feature/login',
      WORKTREE_BRANCH: 'topic',
      WORKTREE_NAME: 'feature--login',
      WORKTREE_PATH: '/repo/feature',
      WORKTREE_COMPOSE_PROJECT_NAME: 'wt-repo-feature--login',
      SOURCE_WORKTREE_PATH: '/repo/main',
      SOURCE_COMPOSE_PROJECT_NAME: 'main-project',
    }
    expect(run.mock.calls.map(call => call[3].env)).toEqual([
      expect.objectContaining({ ...shared, COMPOSE_PROJECT_NAME: 'main-project' }),
      expect.objectContaining({ ...shared, COMPOSE_PROJECT_NAME: 'wt-repo-feature--login' }),
      expect.objectContaining({ ...shared, COMPOSE_PROJECT_NAME: 'wt-repo-feature--login' }),
      expect.objectContaining({ ...shared, COMPOSE_PROJECT_NAME: 'main-project' }),
    ])
    expect(events).toEqual([
      { label: 'Running source.before_create hook (inline script)', status: 'started' },
      { label: 'Running source.before_create hook (inline script)', status: 'completed' },
      { label: 'Running worktree.before_create hook (before.sh)', status: 'started' },
      { label: 'Running worktree.before_create hook (before.sh)', status: 'completed' },
    ])
  })

  it('skips hooks that are not configured', async () => {
    await runCreateHook('source', 'before_create', { hooks: {}, environment })
    await runCreateHook('source', 'after_create', {
      hooks: {
        source: { before_create: 'only-before.sh' },
      },
      environment,
    })
    expect(run).not.toHaveBeenCalled()
  })

  it('starts Compose between the worktree before hooks and the after hooks of every layer', async () => {
    const pluginEnvironment = { ...environment, path: '/repo/feature/plugin', sourceWorktreePath: '/plugin/main' }
    run.mockResolvedValue('')
    const events: Array<{ label: string, status: string }> = []
    await startWithHooks({
      worktree: {
        before_create: { script: 'echo host before' },
        after_create: { script: 'echo host after' },
      },
      source: {
        before_create: { script: 'echo source before' },
        after_create: { script: 'echo source after' },
      },
    }, environment, event => events.push(event), [
      {
        hooks: {
          worktree: {
            before_create: { script: 'echo plugin before' },
            after_create: { script: 'echo plugin after' },
          },
        },
        environment: pluginEnvironment,
        scope: 'plugin',
      },
    ])
    expect(run.mock.calls.map(call => call[1].at(-1))).toEqual([
      'echo host before',
      'echo plugin before',
      '-d',
      'echo host after',
      'echo source after',
      'echo plugin after',
    ])
    expect(run.mock.calls[2]).toEqual([
      'docker',
      [
        'compose',
        '--project-directory',
        '/repo/feature',
        '-f',
        '/repo/feature/compose.yml',
        '-f',
        '/repo/main/.git/wt/override.yml',
        '-p',
        'wt-repo-feature--login',
        'up',
        '-d',
      ],
      '/repo/feature',
      expect.objectContaining({
        env: expect.objectContaining({ COMPOSE_PROJECT_NAME: 'wt-repo-feature--login' }),
      }),
    ])
    expect(run.mock.calls[1][2]).toBe('/repo/feature/plugin')
    expect(events.filter(event => event.status === 'started').map(event => event.label)).toEqual([
      'Running worktree.before_create hook (inline script)',
      'Running plugin worktree.before_create hook (inline script)',
      'Starting Docker Compose services',
      'Running worktree.after_create hook (inline script)',
      'Running source.after_create hook (inline script)',
      'Running plugin worktree.after_create hook (inline script)',
    ])
  })

  it('starts Compose without hooks or nested layers', async () => {
    run.mockResolvedValue('')
    await startWithHooks({}, environment)
    expect(run).toHaveBeenCalledOnce()
    expect(run.mock.calls[0][1]).toEqual(expect.arrayContaining(['up', '-d']))
  })
})
