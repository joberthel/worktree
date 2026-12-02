import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cloneNamedVolumes, composeArgs, composeFilesForWorktree, discoverComposeSource, isExternalComposeVolume, overridePath, prepareVolumeCopy, repositoryIdentifier, resolveSourceVolumes, runCompose, writeVolumeOverride } from './compose.js'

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

  it('maps a config file to the target worktree only when the target has it', async () => {
    const source = join(cwd, 'source')
    const target = join(cwd, 'target')
    await mkdir(join(source, 'docker'), { recursive: true })
    await mkdir(target)
    await writeFile(join(source, 'docker', 'compose.yml'), '')
    await writeFile(join(source, 'compose.yml'), '')
    await writeFile(join(target, 'compose.yml'), '')
    expect(await composeFilesForWorktree([
      join(source, 'compose.yml'),
      join(source, 'docker', 'compose.yml'),
    ], source, target)).toEqual([
      join(target, 'compose.yml'),
      join(source, 'docker', 'compose.yml'),
    ])
  })

  it('fails when a target config file cannot be checked', async () => {
    const source = join(cwd, 'source')
    const target = join(cwd, 'target')
    await mkdir(join(source, 'docker'), { recursive: true })
    await mkdir(target)
    await writeFile(join(target, 'docker'), 'not a directory')
    await expect(composeFilesForWorktree([
      join(source, 'docker', 'compose.yml'),
    ], source, target)).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('discovers a project outside a Git checkout and ignores rows without Compose labels', async () => {
    const missing = join(cwd, 'missing')
    mocks.repositoryInfo.mockRejectedValue(new Error('not a git repository'))
    mocks.run.mockResolvedValue([
      [null, missing, '/a.yml'].map(value => JSON.stringify(value)).join('\t'),
      [
        JSON.stringify('unlabeled'),
        'null',
        JSON.stringify('/b.yml'),
      ].join('\t'),
      row('outside', missing, '/compose.yml'),
    ].join('\n'))
    expect(await discoverComposeSource(missing)).toEqual({
      project: 'outside',
      workingDir: missing,
      files: ['/compose.yml'],
      sourceVolumes: undefined,
      sourceOverride: undefined,
    })
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('refuses an unmanaged project that uses a wt volume override', async () => {
    mocks.run.mockResolvedValue(row('orphan', cwd, `/compose.yml,${overridePath(join(cwd, '.git'), 'orphan')}`))
    await expect(discoverComposeSource(cwd)).rejects.toThrow('Compose project orphan uses a wt volume override but its state is unavailable.')
  })

  it('fails when the project reports no config files', async () => {
    mocks.run.mockResolvedValue(row('empty', cwd, ''))
    await expect(discoverComposeSource(cwd)).rejects.toThrow('No Compose config files found for project empty.')
  })

  it('recognizes external volume definitions', () => {
    expect(isExternalComposeVolume({ external: true })).toBe(true)
    expect(isExternalComposeVolume({
      external: { name: 'shared' },
    })).toBe(true)
    expect(isExternalComposeVolume({ external: false })).toBe(false)
    expect(isExternalComposeVolume({ name: 'local' })).toBe(false)
    expect(isExternalComposeVolume(null)).toBe(false)
    expect(isExternalComposeVolume('shared')).toBe(false)
  })

  it('fails when the copy image cannot be inspected', async () => {
    mocks.run.mockRejectedValueOnce(new Error('Cannot connect to the Docker daemon'))
    await expect(prepareVolumeCopy(cwd)).rejects.toThrow('Cannot connect to the Docker daemon')
    expect(mocks.run).toHaveBeenCalledOnce()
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

  it('resolves no volumes for a project without volume definitions', async () => {
    mocks.run.mockResolvedValueOnce('{}').mockResolvedValueOnce('')
    expect(await resolveSourceVolumes('project', cwd, ['compose.yml'])).toEqual({})
    expect(mocks.run).toHaveBeenCalledTimes(2)
  })

  it('treats a volume that vanished after listing as missing and surfaces other inspect failures', async () => {
    const config = JSON.stringify({
      volumes: {
        db: { name: 'project_db' },
      },
    })
    mocks.run.mockResolvedValueOnce(config).mockResolvedValueOnce('project_db').mockRejectedValueOnce(new Error('Error: No such volume: project_db'))
    await expect(resolveSourceVolumes('project', cwd, ['compose.yml'])).rejects.toThrow('Source project project is missing volume data for: db.')
    mocks.run.mockResolvedValueOnce(config).mockResolvedValueOnce('project_db').mockRejectedValueOnce(new Error('permission denied'))
    await expect(resolveSourceVolumes('project', cwd, ['compose.yml'])).rejects.toThrow('permission denied')
  })

  it('refuses to clone into a volume that reports no labels', async () => {
    mocks.run.mockResolvedValue('')
    await expect(cloneNamedVolumes({ db: 'original' }, owner, cwd, 'copy-image', vi.fn())).rejects.toThrow('ownership labels do not match')
    expect(mocks.run.mock.calls.some(call => call[1][0] === 'run')).toBe(false)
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
