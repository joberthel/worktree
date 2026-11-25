import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cloneNamedVolumes, composeArgs, composeFilesForWorktree, discoverComposeSource, docker, isExternalComposeVolume, overridePath, repositoryIdentifier, worktreeResourceName, writeVolumeOverride } from './compose.js'

const execFile = vi.hoisted(() => vi.fn())
const execFileAsync = vi.hoisted(() => vi.fn())
const repositoryInfo = vi.hoisted(() => vi.fn())
const stateList = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({
  execFile: Object.assign(execFile, { [Symbol.for('nodejs.util.promisify.custom')]: execFileAsync }),
}))
vi.mock('../git/repository.js', () => ({ repositoryInfo }))
vi.mock('../state/store.js', () => ({ StateStore: class { list = stateList } }))

const paths: string[] = []
afterEach(async () => {
  await Promise.all(paths.splice(0).map(async path => rm(path, { recursive: true, force: true })))
})

describe('compose helpers', () => {
  beforeEach(() => {
    execFile.mockReset()
    execFileAsync.mockReset()
    repositoryInfo.mockRejectedValue(new Error('not a git repo'))
    stateList.mockResolvedValue([])
  })

  it('runs docker with arguments and trims stdout', async () => {
    execFileAsync.mockResolvedValue({ stdout: '  ok\n', stderr: '' })
    await expect(docker(['ps', '--all'], '/repo')).resolves.toBe('ok')
    expect(execFileAsync).toHaveBeenCalledWith('docker', ['ps', '--all'], expect.objectContaining({ cwd: '/repo' }))
  })

  it('rejects docker command failures', async () => {
    execFileAsync.mockRejectedValue(new Error('docker unavailable'))
    await expect(docker(['ps'], '/repo')).rejects.toThrow('docker unavailable')
  })

  it('discovers one matching compose project and preserves its file order', async () => {
    execFileAsync
      .mockResolvedValueOnce({ stdout: 'id1\nid2\n', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.docker.compose.project.working_dir': '/repo', 'com.docker.compose.project': 'app', 'com.docker.compose.project.config_files': '/repo/a.yml,/repo/b.yml' }),
        stderr: '',
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.docker.compose.project.working_dir': '/elsewhere', 'com.docker.compose.project': 'other' }),
        stderr: '',
      })
    await expect(discoverComposeSource('/repo')).resolves.toEqual({
      project: 'app',
      workingDir: '/repo',
      files: ['/repo/a.yml', '/repo/b.yml'],
    })
  })

  it('rejects missing and ambiguous compose source projects', async () => {
    execFileAsync.mockResolvedValueOnce({ stdout: '', stderr: '' })
    await expect(discoverComposeSource('/repo')).rejects.toThrow('No Compose project')
    execFileAsync
      .mockResolvedValueOnce({ stdout: 'id1\nid2', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.docker.compose.project.working_dir': '/repo', 'com.docker.compose.project': 'one' }),
        stderr: '',
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.docker.compose.project.working_dir': '/repo', 'com.docker.compose.project': 'two' }),
        stderr: '',
      })
    await expect(discoverComposeSource('/repo')).rejects.toThrow('Multiple Compose projects')
  })

  it('ignores containers that have no compose project label', async () => {
    execFileAsync
      .mockResolvedValueOnce({ stdout: 'id', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.docker.compose.project.working_dir': '/repo' }),
        stderr: '',
      })
    await expect(discoverComposeSource('/repo')).rejects.toThrow('No Compose project')
  })

  it('uses the current directory for containers without a working-directory label', async () => {
    execFileAsync
      .mockResolvedValueOnce({ stdout: 'id', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.docker.compose.project': 'app' }),
        stderr: '',
      })
    await expect(discoverComposeSource(process.cwd())).resolves.toMatchObject({
      project: 'app',
      workingDir: process.cwd(),
    })
  })

  it('uses saved original compose files for a managed source worktree', async () => {
    repositoryInfo.mockResolvedValue({ gitCommonDir: '/repo/.git' })
    stateList.mockResolvedValue([
      {
        projectName: 'app',
        path: '/repo/feature',
        sourceWorktreePath: '/repo',
        composeFiles: ['/repo/compose.yml', '/repo/compose.dev.yml'],
        volumes: { database: 'feature-database-volume' },
      },
    ])
    execFileAsync
      .mockResolvedValueOnce({ stdout: 'id', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          'com.docker.compose.project.working_dir': '/repo/feature',
          'com.docker.compose.project': 'app',
          'com.docker.compose.project.config_files': '/repo/compose.yml,/repo/.git/wt/feature.compose.yml',
        }),
        stderr: '',
      })
    await expect(discoverComposeSource('/repo/feature')).resolves.toEqual({
      project: 'app',
      workingDir: '/repo/feature',
      files: ['/repo/compose.yml', '/repo/compose.dev.yml'],
      sourceVolumes: { database: 'feature-database-volume' },
    })
  })

  it('uses target worktree copies of Compose files and falls back for other files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-compose-files-'))
    paths.push(root)
    const source = join(root, 'source')
    const target = join(root, 'target')
    const external = join(root, 'external.yml')
    await mkdir(source)
    await mkdir(target)
    for (const file of ['compose.yaml', 'compose.override.yml']) {
      await writeFile(join(source, file), 'services: {}\n')
      await writeFile(join(target, file), 'services: {}\n')
    }
    await writeFile(join(source, 'untracked.yml'), 'services: {}\n')
    await writeFile(external, 'services: {}\n')
    await expect(composeFilesForWorktree([
      join(source, 'compose.yaml'),
      join(source, 'compose.override.yml'),
      join(source, 'untracked.yml'),
      external,
    ], source, target)).resolves.toEqual([
      join(target, 'compose.yaml'),
      join(target, 'compose.override.yml'),
      join(source, 'untracked.yml'),
      external,
    ])
  })

  it('propagates target Compose file errors other than a missing file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wt-compose-file-error-'))
    paths.push(root)
    const source = join(root, 'source')
    const target = join(root, 'target')
    await mkdir(source)
    await writeFile(join(source, 'compose.yml'), 'services: {}\n')
    await writeFile(target, 'not a directory')
    await expect(composeFilesForWorktree([
      join(source, 'compose.yml'),
    ], source, target))
      .rejects
      .toMatchObject({ code: 'ENOTDIR' })
  })

  it('returns no mappings when the compose project has no containers', async () => {
    execFileAsync
      .mockResolvedValueOnce({
        stdout: JSON.stringify({}),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
    await expect(cloneNamedVolumes('app', 'repo-id', 'feature', '/repo', ['/repo/compose.yml'])).resolves.toEqual({})
  })

  it('clones named volumes from a managed source worktree', async () => {
    execFileAsync
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          volumes: { database: {} },
        }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
      .mockResolvedValueOnce({ stdout: 'created', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.wt.repository': 'repo-id', 'com.wt.worktree': 'next' }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
    await expect(cloneNamedVolumes('managed-project', 'repo-id', 'next', '/repo/feature', ['/repo/compose.yml'], {
      sourceVolumes: { database: 'feature-database-volume' },
    })).resolves.toEqual({ database: 'wt-repo-id-next-database' })
    expect(execFileAsync.mock.calls.at(-1)?.[1]).toContain('feature-database-volume:/src:ro')
  })

  it('skips managed volumes declared external by the source compose file', async () => {
    execFileAsync
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          volumes: {
            database: { external: true },
          },
        }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
    await expect(cloneNamedVolumes('managed-project', 'repo-id', 'next', '/repo/feature', ['/repo/compose.yml'], {
      sourceVolumes: { database: 'feature-database-volume' },
    })).resolves.toEqual({})
  })

  it('ignores mounts whose volume labels cannot be read', async () => {
    execFileAsync
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          volumes: { database: {} },
        }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: 'container-1', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify([
          { Type: 'volume', Name: 'source-db' },
        ]),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
    await expect(cloneNamedVolumes('app', 'repo-id', 'feature', '/repo', ['/repo/compose.yml'])).resolves.toEqual({})
  })

  it('clones local named volumes once and excludes external volumes', async () => {
    execFileAsync
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          volumes: {
            database: {},
            shared: { external: true },
          },
        }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: 'container-1', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify([
          { Type: 'volume', Name: 'source-db' },
          { Type: 'volume', Name: 'external-shared' },
          { Type: 'bind', Name: 'ignored' },
        ]),
        stderr: '',
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.docker.compose.project': 'app', 'com.docker.compose.volume': 'database' }),
        stderr: '',
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.docker.compose.project': 'app', 'com.docker.compose.volume': 'shared' }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: 'created', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.wt.repository': 'repo-id', 'com.wt.worktree': 'feature' }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
    const saved: Array<Record<string, string>> = []
    await expect(cloneNamedVolumes('app', 'repo-id', 'feature', '/repo', ['/repo/compose.yml'], {
      onVolume: async (mapping) => {
        saved.push(mapping)
      },
    })).resolves.toEqual({ database: 'wt-repo-id-feature-database' })
    expect(saved).toHaveLength(1)
    expect(execFileAsync.mock.calls.at(-1)?.[1]).toContain('source-db:/src:ro')
    expect(execFileAsync.mock.calls.at(-1)?.[1]).toContain('wt-repo-id-feature-database:/dst')
  })

  it('uses readable volume slugs and rejects names that collapse to the same slug', async () => {
    execFileAsync
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          volumes: { 'db.foo': {}, 'db-foo': {} },
        }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
      .mockResolvedValueOnce({ stdout: 'created', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.wt.repository': 'repo-id', 'com.wt.worktree': 'feat/foo' }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
    await expect(cloneNamedVolumes('app', 'repo-id', 'feat/foo', '/repo', ['/repo/compose.yml'], {
      sourceVolumes: { 'db.foo': 'source-one', 'db-foo': 'source-two' },
    })).rejects.toThrow(/same worktree volume name/)
    expect(execFileAsync).toHaveBeenCalledTimes(2)
  })

  it('refuses to clone into a destination volume with incorrect ownership labels', async () => {
    execFileAsync
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          volumes: { database: {} },
        }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: 'container-1', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify([
          { Type: 'volume', Name: 'source-db' },
        ]),
        stderr: '',
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.docker.compose.project': 'app', 'com.docker.compose.volume': 'database' }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: 'created', stderr: '' })
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
    await expect(cloneNamedVolumes('app', 'repo-id', 'feature', '/repo', ['/repo/compose.yml']))
      .rejects
      .toThrow('ownership labels do not match')
  })

  it('clones a source volume when no metadata callback is supplied', async () => {
    execFileAsync
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          volumes: { database: {} },
        }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: 'container-1', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify([
          { Type: 'volume', Name: 'source-db' },
        ]),
        stderr: '',
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.docker.compose.project': 'app', 'com.docker.compose.volume': 'database' }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: 'created', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ 'com.wt.repository': 'repo-id', 'com.wt.worktree': 'feature' }),
        stderr: '',
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
    await expect(cloneNamedVolumes('app', 'repo-id', 'feature', '/repo', ['/repo/compose.yml']))
      .resolves
      .toEqual({ database: 'wt-repo-id-feature-database' })
  })
  it('preserves compose files and pins project directory and name', () => {
    expect(composeArgs(['compose.yml', 'compose.dev.yml'], '/meta/target.yml', 'wt-repo-feature', '/work/feature', ['ps'])).toEqual([
      'compose',
      '--project-directory',
      '/work/feature',
      '-f',
      'compose.yml',
      '-f',
      'compose.dev.yml',
      '-f',
      '/meta/target.yml',
      '-p',
      'wt-repo-feature',
      'ps',
    ])
  })

  it('generates external named volume overrides', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'wt-compose-test-'))
    paths.push(directory)
    const path = join(directory, 'override.yml')
    await writeVolumeOverride(path, { database: 'wt-repo-feature-db' })
    const contents = await readFile(path, 'utf8')
    expect(contents).toContain('database:')
    expect(contents).toContain('external: true')
    expect(contents).toContain('name: "wt-repo-feature-db"')
  })

  it('writes a valid empty volumes map when there are no eligible volumes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'wt-compose-empty-'))
    paths.push(directory)
    const path = join(directory, 'override.yml')
    await writeVolumeOverride(path, {})
    expect(await readFile(path, 'utf8')).toBe('volumes: {}\n')
  })

  it('uses stable repository identifiers and metadata override locations', () => {
    expect(repositoryIdentifier('/projects/example')).toMatch(/^example-[a-f\d]{8}$/)
    expect(overridePath('/repo/.git', 'feature')).toBe('/repo/.git/wt/feature.compose.yml')
    expect(overridePath('/repo/.git', 'feature/login')).toBe('/repo/.git/wt/feature%2Flogin.compose.yml')
    expect(worktreeResourceName('feature/login')).toBe('feature--login')
    expect(worktreeResourceName('feature-login')).toBe('feature-login')
    expect(worktreeResourceName('Feature/JIRA-123')).toBe('feature--jira-123')
  })

  it('recognizes boolean and named external volume declarations', () => {
    expect(isExternalComposeVolume({ external: true })).toBe(true)
    expect(isExternalComposeVolume({
      external: { name: 'shared' },
    })).toBe(true)
    expect(isExternalComposeVolume({ name: 'local' })).toBe(false)
    expect(isExternalComposeVolume(null)).toBe(false)
  })
})
