import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkoutProjects, discoverComposeSource, overridePath } from '../compose.js'

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  repositoryInfo: vi.fn(),
  list: vi.fn(),
}))
vi.mock('../../operations/process.js', async original => ({
  ...await original<typeof import('../../operations/process.js')>(),
  run: mocks.run,
}))
vi.mock('../../git/repository.js', () => ({ repositoryInfo: mocks.repositoryInfo }))
vi.mock('../../state/store.js', () => ({ StateStore: class { list = mocks.list } }))

describe('discovering the Compose project of a checkout', () => {
  let base: string
  let cwd: string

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

  it('lists each project whose project directory is the checkout, given through a symbolic link, with the files of its first container', async () => {
    const alias = join(cwd, 'alias')
    await symlink(cwd, alias)
    mocks.run.mockResolvedValueOnce(`${row('shop', cwd, '/a.yml,/b.yml')}\n${row('other', '/other', '')}\n${row('older', cwd, '')}\n${row('shop', cwd, '/c.yml')}\n${row('', cwd, '')}\n${row('unlabeled', '', '')}`)
    expect(await checkoutProjects(alias)).toEqual([
      { name: 'older', files: [] },
      {
        name: 'shop',
        files: ['/a.yml', '/b.yml'],
      },
    ])
    mocks.run.mockResolvedValueOnce(row('gone', join(cwd, 'gone'), ''))
    expect(await checkoutProjects(join(cwd, 'gone'))).toEqual([
      { name: 'gone', files: [] },
    ])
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
})
