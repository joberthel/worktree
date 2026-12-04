import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { containerAddresses, orbstackNetwork, parseDomains, projectUrls } from './orbstack.js'

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
}))
vi.mock('../operations/process.js', () => ({ run: mocks.run }))

/** The files that were opened, in order. */
const reads = vi.hoisted(() => [] as string[])
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      reads.push(String(args[0]))
      return fs.open(...args)
    },
  }
})

/** Answers `docker info`, `orbctl` and `docker ps` like the given engine would. */
function engine({ system, https, containers = '' }: { system: string, https?: string, containers?: string }) {
  mocks.run.mockImplementation(async (command: string, args: string[]) => {
    if (command === 'orbctl') {
      return https === undefined
        ? Promise.reject(new Error('orbctl not found'))
        : https
    }
    if (args[0] === 'info')
      return system
    return containers
  })
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('detecting OrbStack', () => {
  it('reads the HTTPS setting when Docker runs on OrbStack', async () => {
    engine({ system: 'OrbStack', https: 'false' })
    expect(await orbstackNetwork('/repo')).toEqual({ scheme: 'http' })
    expect(mocks.run).toHaveBeenCalledWith('orbctl', ['config', 'get', 'network.https'], '/repo', { timeout: 2000 })
  })

  it('assumes HTTPS when orbctl cannot answer', async () => {
    engine({ system: 'OrbStack' })
    expect(await orbstackNetwork('/repo')).toEqual({ scheme: 'https' })
  })

  it('ignores other Docker engines and an unreachable daemon', async () => {
    engine({ system: 'Docker Desktop', https: 'true' })
    expect(await orbstackNetwork('/repo')).toBeUndefined()
    mocks.run.mockRejectedValue(new Error('daemon unavailable'))
    expect(await orbstackNetwork('/repo')).toBeUndefined()
  })
})

describe('container addresses', () => {
  it('parses the domains label without wildcards or blanks', () => {
    expect(parseDomains(' shop.orb.local, *.shop.orb.local,,de.shop.orb.local ')).toEqual(['shop.orb.local', 'de.shop.orb.local'])
    expect(parseDomains('')).toEqual([])
  })

  it('uses the service domain and falls back to container names for scaled services', () => {
    expect(containerAddresses([
      {
        name: 'p-web-1',
        service: 'web',
        domains: ['shop.orb.local'],
      },
      { name: 'p-worker-1', service: 'worker', domains: [] },
      { name: 'p-worker-2', service: 'worker', domains: [] },
    ], 'p', { scheme: 'https' })).toEqual([
      {
        hostname: 'web.p.orb.local',
        urls: ['https://shop.orb.local'],
      },
      { hostname: 'p-worker-1.orb.local', urls: [] },
      { hostname: 'p-worker-2.orb.local', urls: [] },
    ])
  })
})

describe('project URLs', () => {
  let base: string

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), 'wt-orbstack-')))
    reads.length = 0
  })

  afterEach(async () => {
    await rm(base, { recursive: true, force: true })
  })

  /** A `docker ps` row of a container with custom domains, created from `files` in the temporary directory. */
  function row(project: string, service: string, domains: string, files: string[] = []) {
    return [
      project,
      service,
      base,
      files.map(file => join(base, file)).join(','),
      domains,
    ].join('\t')
  }

  it('picks the custom domain closest to the root, then the first in its label', async () => {
    engine({
      system: 'OrbStack',
      https: 'true',
      containers: [
        row('shop', 'web', 'web.shop.orb.local,shop.orb.local,de.shop.orb.local'),
        row('shop', 'adminer', 'adminer.shop.orb.local'),
        row('other', 'app', 'app.other.orb.local,de.other.orb.local'),
        'wild\t\t\t\t*.wild.orb.local',
        'bare',
        '',
      ].join('\n'),
    })
    const url = await projectUrls('/repo')
    expect(await url('shop')).toBe('https://shop.orb.local')
    expect(await url('other')).toBe('https://app.other.orb.local')
    expect(await url('wild')).toBeUndefined()
    expect(await url('unknown')).toBeUndefined()
    expect(mocks.run).toHaveBeenCalledWith('docker', expect.arrayContaining([
      'ps',
      '-a',
      '--filter',
      'label=dev.orbstack.domains',
    ]), '/repo', expect.anything())
  })

  it('breaks ties between services by the order of their Compose files', async () => {
    await writeFile(join(base, 'compose.yml'), 'services:\n  web: {}\n  api: {}\n')
    await writeFile(join(base, 'compose.override.yml'), 'services:\n  admin: {}\n')
    const files = ['compose.yml', 'compose.override.yml']
    engine({
      system: 'OrbStack',
      containers: [
        row('shop', 'admin', 'admin.shop.orb.local', files),
        row('shop', 'stray', 'aaa.shop.orb.local', files),
        row('shop', 'api', 'api.shop.orb.local', files),
        row('shop', 'web', 'www.shop.orb.local,de.shop.orb.local', files),
        row('override', 'admin', 'admin.override.orb.local', files),
        row('override', 'stray', 'aaa.override.orb.local', files),
        row('gone', 'a', 'z.gone.orb.local', ['gone.yml']),
        row('gone', 'b', 'y.gone.orb.local,x.gone.orb.local', ['gone.yml']),
      ].join('\n'),
    })
    const url = await projectUrls('/repo')
    expect(await url('shop')).toBe('https://www.shop.orb.local')
    expect(await url('override')).toBe('https://admin.override.orb.local')
    // Without readable files, the position in the label decides, then the domain, as before.
    expect(await url('gone')).toBe('https://y.gone.orb.local')
  })

  it('reads the Compose files once, and only when domains of several services tie', async () => {
    await writeFile(join(base, 'compose.yml'), 'services:\n  web: {}\n  api: {}\n')
    const files = ['compose.yml']
    engine({
      system: 'OrbStack',
      containers: [
        row('single', 'web', 'b.single.orb.local,a.single.orb.local', files),
        row('closest', 'api', 'closest.orb.local', files),
        row('closest', 'web', 'web.closest.orb.local', files),
        row('tied', 'api', 'api.tied.orb.local', files),
        row('tied', 'web', 'web.tied.orb.local', files),
      ].join('\n'),
    })
    const url = await projectUrls('/repo')
    expect(await url('single')).toBe('https://b.single.orb.local')
    expect(await url('closest')).toBe('https://closest.orb.local')
    expect(reads).toEqual([])
    expect(await Promise.all([
      url('tied'),
      url('tied'),
    ])).toEqual(['https://web.tied.orb.local', 'https://web.tied.orb.local'])
    expect(reads).toEqual([
      join(base, 'compose.yml'),
    ])
  })

  it('does not list containers without OrbStack', async () => {
    engine({ system: 'Docker Desktop' })
    const url = await projectUrls('/repo')
    expect(await url('shop')).toBeUndefined()
    expect(mocks.run).not.toHaveBeenCalledWith('docker', expect.arrayContaining(['ps']), expect.anything(), expect.anything())
  })
})
