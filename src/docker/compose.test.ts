import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withOperationSignal } from '../operations/process.js'
import { cloneNamedVolumes, composeArgs, composeFilesForWorktree, discoverComposeSource, isExternalComposeVolume, overridePath, prepareVolumeCopy, repositoryIdentifier, resolveSourceVolumes, runCompose, writeVolumeOverride } from './compose.js'

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  repositoryInfo: vi.fn(),
  list: vi.fn(),
}))
vi.mock('../operations/process.js', async original => ({
  ...await original<typeof import('../operations/process.js')>(),
  run: mocks.run,
}))
vi.mock('../git/repository.js', () => ({ repositoryInfo: mocks.repositoryInfo }))
vi.mock('../state/store.js', () => ({ StateStore: class { list = mocks.list } }))

describe('compose resources', () => {
  let base: string
  let cwd: string
  const owner = { repositoryId: 'repo', name: 'feature' }
  const copy = { image: 'copy-image', pauseSource: false }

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
    await expect(cloneNamedVolumes({ db: 'original' }, owner, cwd, copy, vi.fn())).rejects.toThrow('ownership labels do not match')
    expect(mocks.run.mock.calls.some(call => call[1][0] === 'run')).toBe(false)
  })

  it('records a unique target before cloning, checks ownership and detects source replacement', async () => {
    mocks.run.mockImplementation(async (_bin, [resource, action, ...args]: string[]) => {
      if (resource === 'volume' && action === 'inspect' && args[1] === '{{json .Labels}}')
        return JSON.stringify({ 'com.wt.repository': 'repo', 'com.wt.worktree': 'feature' })
      return 'stable source metadata'
    })
    const record = vi.fn()
    const first = await cloneNamedVolumes({ db: 'original' }, owner, cwd, copy, record)
    const second = await cloneNamedVolumes({ db: 'original' }, owner, cwd, copy, record)
    expect(first.db).not.toBe(second.db)
    expect(record).toHaveBeenCalledWith(first.db, first)
    expect(mocks.run).toHaveBeenCalledWith('docker', expect.arrayContaining([
      'run',
      '--init',
      'TINI_KILL_PROCESS_GROUP=1',
      'copy-image',
      expect.stringContaining('pipefail'),
    ]), cwd, expect.anything())
    expect(mocks.run.mock.calls.some(call => ['ps', 'pause'].includes(call[1][0]))).toBe(false)
    mocks.run.mockResolvedValue('{}')
    await expect(cloneNamedVolumes({ db: 'original' }, owner, cwd, copy, record)).rejects.toThrow('ownership labels')
    mocks.run.mockResolvedValueOnce('before').mockResolvedValueOnce('').mockResolvedValueOnce('{"com.wt.repository":"repo","com.wt.worktree":"feature"}').mockResolvedValueOnce('').mockResolvedValueOnce('after')
    await expect(cloneNamedVolumes({ db: 'original' }, owner, cwd, copy, record)).rejects.toThrow('Source volume original was removed or recreated while it was being cloned.')
  })

  describe('cloning several volumes', () => {
    const sources = {
      db: 'source-db',
      search: 'source-search',
      cache: 'source-cache',
      uploads: 'source-uploads',
      queue: 'source-queue',
    }

    /**
     * Answers the Docker calls of a clone and logs volume creations and
     * copies. Each copy runs until the test finishes or fails it.
     */
    function holdCopies() {
      const log: string[] = []
      const copies: { source: string, finish: () => void, fail: (error: Error) => void }[] = []
      let running = 0
      let mostRunning = 0
      mocks.run.mockImplementation(async (_bin, args: string[]) => {
        const [resource, action, ...rest] = args
        if (resource === 'volume' && action === 'inspect') {
          return rest[1] === '{{json .Labels}}'
            ? JSON.stringify({ 'com.wt.repository': 'repo', 'com.wt.worktree': 'feature' })
            : 'stable source metadata'
        }
        if (resource === 'volume' && action === 'create')
          log.push(`create ${rest.at(-1)}`)
        if (resource !== 'run')
          return ''
        const source = args.find(arg => arg.endsWith(':/src:ro'))!.replace(':/src:ro', '')
        log.push(`copy ${source} into ${args.find(arg => arg.endsWith(':/dst'))!.replace(':/dst', '')}`)
        running++
        mostRunning = Math.max(mostRunning, running)
        try {
          await new Promise<void>((finish, fail) => copies.push({ source, finish, fail }))
          return ''
        }
        finally { running-- }
      })
      return {
        log,
        copies,
        running: () => running,
        mostRunning: () => mostRunning,
      }
    }

    /** Lets every pending promise callback run. */
    async function flush() {
      await new Promise(resolve => setImmediate(resolve))
    }

    /** Tells whether `clone` has settled. */
    function track(clone: Promise<unknown>) {
      const state = { settled: false }
      const settle = () => {
        state.settled = true
      }
      void clone.then(settle, settle)
      return state
    }

    it('records and creates every target one at a time before it copies at most three volumes at once', async () => {
      const docker = holdCopies()
      let saving = 0
      let mostSaving = 0
      const record = vi.fn(async (volume: string) => {
        saving++
        mostSaving = Math.max(mostSaving, saving)
        docker.log.push(`record ${volume}`)
        await flush()
        saving--
      })
      const clone = cloneNamedVolumes(sources, owner, cwd, copy, record)
      const progress = track(clone)
      await vi.waitFor(() => expect(docker.copies).toHaveLength(3))
      await flush()
      expect(docker.copies).toHaveLength(3)
      docker.copies[2].finish()
      await vi.waitFor(() => expect(docker.copies).toHaveLength(4))
      docker.copies[0].finish()
      await vi.waitFor(() => expect(docker.copies).toHaveLength(5))
      docker.copies[4].finish()
      docker.copies[1].finish()
      await flush()
      expect(progress.settled).toBe(false)
      docker.copies[3].finish()
      const mapping = await clone
      expect(Object.keys(mapping)).toEqual(Object.keys(sources))
      const targets = Object.values(mapping)
      expect(record.mock.calls).toEqual(targets.map((target, index) => [
        target,
        Object.fromEntries(Object.entries(mapping).slice(0, index + 1)),
      ]))
      expect(mostSaving).toBe(1)
      expect(docker.log).toEqual([
        ...targets.flatMap(target => [`record ${target}`, `create ${target}`]),
        `copy source-db into ${mapping.db}`,
        `copy source-search into ${mapping.search}`,
        `copy source-cache into ${mapping.cache}`,
        `copy source-uploads into ${mapping.uploads}`,
        `copy source-queue into ${mapping.queue}`,
      ])
      expect(docker.mostRunning()).toBe(3)
    })

    it('pauses the containers that use the source volumes from before the first copy until the last has finished', async () => {
      const docker = holdCopies()
      const answer = mocks.run.getMockImplementation()!
      mocks.run.mockImplementation(async (bin: string, args: string[]) => {
        if (args[0] === 'ps')
          return 'app\nsearch'
        if (['pause', 'unpause'].includes(args[0]))
          docker.log.push(args.join(' '))
        return answer(bin, args)
      })
      const clone = cloneNamedVolumes(sources, owner, cwd, { ...copy, pauseSource: true }, vi.fn())
      for (let copied = 0; copied < 5; copied++) {
        await vi.waitFor(() => expect(docker.copies.length).toBeGreaterThan(copied))
        expect(docker.log).not.toContain('unpause app search')
        docker.copies[copied].finish()
      }
      const mapping = await clone
      expect(mocks.run).toHaveBeenCalledWith('docker', [
        'ps',
        '--quiet',
        '--no-trunc',
        '--filter',
        'status=running',
        ...Object.values(sources).flatMap(volume => ['--filter', `volume=${volume}`]),
      ], cwd)
      expect(docker.log).toEqual([
        ...Object.values(mapping).map(target => `create ${target}`),
        'pause app',
        'pause search',
        ...Object.entries(sources).map(([name, source]) => `copy ${source} into ${mapping[name]}`),
        'unpause app search',
      ])
    })

    it('clones and pauses nothing without source volumes', async () => {
      const record = vi.fn()
      await expect(cloneNamedVolumes({}, owner, cwd, { ...copy, pauseSource: true }, record)).resolves.toEqual({})
      expect(record).not.toHaveBeenCalled()
      expect(mocks.run).not.toHaveBeenCalled()
    })

    it('copies nothing when a later target cannot be created', async () => {
      const docker = holdCopies()
      const answer = mocks.run.getMockImplementation()!
      mocks.run.mockImplementation(async (bin: string, args: string[]) => {
        if (args.at(-1) === 'source-cache')
          throw new Error('Error: No such volume: source-cache')
        return answer(bin, args)
      })
      const record = vi.fn()
      await expect(cloneNamedVolumes(sources, owner, cwd, copy, record)).rejects.toThrow('No such volume: source-cache')
      const recorded = record.mock.calls.map(([volume]) => volume as string)
      expect(recorded).toHaveLength(3)
      expect(docker.log).toEqual(recorded.slice(0, 2).map(volume => `create ${volume}`))
    })

    it('starts no further copies after a copy fails and throws the first error once the running copies settle', async () => {
      const docker = holdCopies()
      const clone = cloneNamedVolumes(sources, owner, cwd, copy, vi.fn())
      const progress = track(clone)
      await vi.waitFor(() => expect(docker.copies).toHaveLength(3))
      const failure = new Error('copy of search failed')
      docker.copies[1].fail(failure)
      await flush()
      docker.copies[0].fail(new Error('copy of db failed later'))
      await flush()
      expect(progress.settled).toBe(false)
      expect(docker.running()).toBe(1)
      docker.copies[2].finish()
      await expect(clone).rejects.toBe(failure)
      expect(docker.running()).toBe(0)
      expect(docker.copies.map(({ source }) => source)).toEqual(['source-db', 'source-search', 'source-cache'])
    })

    it('starts no further copies after an interruption and throws it once the running copies settle', async () => {
      const docker = holdCopies()
      const controller = new AbortController()
      const interrupted = new Error('Interrupted by SIGINT.')
      const clone = withOperationSignal(controller.signal, async () => cloneNamedVolumes(sources, owner, cwd, copy, vi.fn()))
      const progress = track(clone)
      await vi.waitFor(() => expect(docker.copies).toHaveLength(3))
      controller.abort(interrupted)
      docker.copies[0].finish()
      await flush()
      expect(docker.copies).toHaveLength(3)
      docker.copies[1].fail(interrupted)
      await flush()
      expect(progress.settled).toBe(false)
      docker.copies[2].fail(interrupted)
      await expect(clone).rejects.toBe(interrupted)
      expect(docker.running()).toBe(0)
      expect(docker.copies).toHaveLength(3)
    })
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
