import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cloneNamedVolumes, composeArgs, composeFilesForWorktree, discoverComposeSource, overridePath, prepareVolumeCopy, repositoryIdentifier, resolveSourceVolumes, runCompose, writeVolumeOverride } from './compose.js'

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  repositoryInfo: vi.fn(),
  list: vi.fn(),
}))
vi.mock('../operations/process.js', () => ({ run: mocks.run }))
vi.mock('../git/repository.js', () => ({ repositoryInfo: mocks.repositoryInfo }))
vi.mock('../state/store.js', () => ({ StateStore: class { list = mocks.list } }))

describe('compose resources', () => {
  let base: string
  let cwd: string
  const owner = { repositoryId: 'repo', name: 'feature' }

  beforeEach(async () => {
    vi.resetAllMocks()
    base = await mkdtemp(join(tmpdir(), 'wt-compose-'))
    cwd = await realpath(base)
    mocks.repositoryInfo.mockResolvedValue({
      gitCommonDir: join(cwd, '.git'),
    })
    mocks.list.mockResolvedValue([])
  })

  afterEach(async () => rm(base, { recursive: true, force: true }))

  function row(project: string, directory: string, files: string) {
    return [project, directory, files].map(value => JSON.stringify(value)).join('\t')
  }

  it('uses saved config and clone bindings for a symlinked managed source', async () => {
    const alias = join(cwd, 'alias')
    await symlink(cwd, alias)
    const sourceFile = join(cwd, 'compose.yml')
    const override = overridePath(join(cwd, '.git'), 'my/feature')
    mocks.list.mockResolvedValue([
      {
        projectName: 'current',
        path: alias,
        composeFiles: [sourceFile],
        sourceWorktreePath: cwd,
        overridePath: override,
        volumes: { db: 'clone' },
      },
    ])
    mocks.run.mockResolvedValue([
      row('ignored', '/other', 'other.yml'),
      row('current', alias, `${sourceFile},${override}`),
    ].join('\n'))
    expect(await discoverComposeSource(cwd)).toEqual({
      project: 'current',
      workingDir: cwd,
      files: [sourceFile],
      sourceVolumes: { db: 'clone' },
      sourceOverride: override,
    })
    expect(mocks.run).toHaveBeenCalledOnce()
  })

  it('keeps the full reported file list and rejects competing sources', async () => {
    mocks.run.mockResolvedValueOnce(row('source', cwd, '/a.yml,/b.yml'))
    expect(await discoverComposeSource(cwd)).toMatchObject({
      project: 'source',
      files: ['/a.yml', '/b.yml'],
    })
    mocks.run.mockResolvedValueOnce([
      row('source', cwd, '/a.yml'),
      row('source', cwd, '/b.yml'),
    ].join('\n'))
    await expect(discoverComposeSource(cwd)).rejects.toThrow('disagree about their config files')
    mocks.run.mockResolvedValueOnce([
      row('source', cwd, '/a.yml'),
      row('other', cwd, '/b.yml'),
    ].join('\n'))
    await expect(discoverComposeSource(cwd)).rejects.toThrow('Multiple Compose projects')
    mocks.run.mockResolvedValueOnce('')
    await expect(discoverComposeSource(cwd)).rejects.toThrow('No Compose project found')
  })

  it('routes all Compose calls through the pinned project and mapped files', async () => {
    const original = join(cwd, 'compose.yml')
    const target = join(cwd, 'target')
    const existing = join(cwd, 'override.yml')
    await writeFile(existing, 'services: {}')
    const mapped = await composeFilesForWorktree([
      join(target, '../override.yml'),
      original,
      '/shared/compose.yml',
    ], target, cwd)
    expect(mapped).toEqual([existing, original, '/shared/compose.yml'])
    const state = {
      path: cwd,
      projectName: 'p',
      overridePath: join(cwd, 'clone.yml'),
    }
    await runCompose(state, mapped, ['up', '-d'])
    expect(mocks.run).toHaveBeenCalledWith('docker', composeArgs(mapped, state.overridePath, 'p', cwd, ['up', '-d']), cwd, expect.objectContaining({
      env: expect.objectContaining({ COMPOSE_PROJECT_NAME: 'p' }),
    }))
  })

  it('preflights the pinned copy image and obtains it when it is missing', async () => {
    mocks.run.mockRejectedValueOnce(new Error('no such image')).mockResolvedValueOnce('')
    const image = await prepareVolumeCopy(cwd)
    expect(image).toMatch(/^debian:trixie-slim@sha256:[0-9a-f]{64}$/)
    expect(mocks.run).toHaveBeenLastCalledWith('docker', ['pull', image], cwd, expect.anything())
  })

  it('resolves retained named volumes without inspecting containers', async () => {
    mocks.run.mockResolvedValueOnce(JSON.stringify({
      volumes: {
        db: { name: 'project_db' },
        cache: { name: 'project_cache' },
        shared: { external: true },
      },
    })).mockResolvedValueOnce('project_db\nproject_cache').mockResolvedValue('volume exists')
    expect(await resolveSourceVolumes('project', cwd, ['compose.yml'], { db: 'parent_clone' }, { db: 'old_clone' })).toEqual({
      db: 'parent_clone',
      cache: 'project_cache',
    })
    expect(mocks.run.mock.calls.some(call => call[1][0] === 'ps')).toBe(false)
  })

  it('fails when a declared or previous volume has no source', async () => {
    mocks.run.mockResolvedValueOnce(JSON.stringify({
      volumes: {
        db: { name: 'project_db' },
      },
    })).mockResolvedValueOnce('')
    await expect(resolveSourceVolumes('project', cwd, ['compose.yml'], {}, { vanished: 'old' })).rejects.toThrow(/vanished, db/)
  })

  it('records a unique target before cloning, checks ownership and detects source replacement', async () => {
    mocks.run.mockImplementation(async (_bin, [resource, action, ...args]: string[]) => {
      if (resource === 'volume' && action === 'inspect' && args[1] === '{{json .Labels}}')
        return JSON.stringify({ 'com.wt.repository': 'repo', 'com.wt.worktree': 'feature' })
      return 'stable source metadata'
    })
    const record = vi.fn()
    const first = await cloneNamedVolumes({ db: 'original' }, owner, cwd, 'copy-image', record)
    const second = await cloneNamedVolumes({ db: 'original' }, owner, cwd, 'copy-image', record)
    expect(first.db).not.toBe(second.db)
    expect(record).toHaveBeenCalledWith(first.db, first)
    expect(mocks.run).toHaveBeenCalledWith('docker', expect.arrayContaining([
      'run',
      'copy-image',
      expect.stringContaining('pipefail'),
    ]), cwd, expect.anything())
    mocks.run.mockResolvedValue('{}')
    await expect(cloneNamedVolumes({ db: 'original' }, owner, cwd, 'copy-image', record)).rejects.toThrow('ownership labels')
    mocks.run.mockResolvedValueOnce('before').mockResolvedValueOnce('').mockResolvedValueOnce('{"com.wt.repository":"repo","com.wt.worktree":"feature"}').mockResolvedValueOnce('').mockResolvedValueOnce('after')
    await expect(cloneNamedVolumes({ db: 'original' }, owner, cwd, 'copy-image', record)).rejects.toThrow('changed during the copy')
  })

  it('replaces Compose volume definitions and preserves names with punctuation', async () => {
    const file = join(cwd, 'override.yml')
    await writeVolumeOverride(file, { 'db.data': 'physical-name' })
    expect(await readFile(file, 'utf8')).toBe('volumes:\n  "db.data": !override\n    external: true\n    name: "physical-name"\n')
    await writeVolumeOverride(file, {})
    expect(await readFile(file, 'utf8')).toBe('volumes: {}\n')
  })

  it('assigns distinct identities to two Git directories under the same parent', () => {
    expect(repositoryIdentifier(resolve('/git/a.git'), '/code')).not.toBe(repositoryIdentifier(resolve('/git/b.git'), '/code'))
    expect(repositoryIdentifier('/code/.git', '/code')).toBe(repositoryIdentifier('/code'))
  })
})
