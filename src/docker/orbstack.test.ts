import { beforeEach, describe, expect, it, vi } from 'vitest'
import { containerAddresses, orbstackNetwork, parseDomains, projectUrls } from './orbstack.js'

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
}))
vi.mock('../operations/process.js', () => ({ run: mocks.run }))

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
  it('picks the custom domain closest to the root, then the first in its label', async () => {
    engine({
      system: 'OrbStack',
      https: 'true',
      containers: [
        'shop\tweb.shop.orb.local,shop.orb.local,de.shop.orb.local',
        'shop\tadminer.shop.orb.local',
        'other\tapp.other.orb.local,de.other.orb.local',
        'tied\tb.tied.orb.local',
        'tied\ta.tied.orb.local',
        'wild\t*.wild.orb.local',
        '',
      ].join('\n'),
    })
    const url = await projectUrls('/repo')
    expect(url('shop')).toBe('https://shop.orb.local')
    expect(url('other')).toBe('https://app.other.orb.local')
    expect(url('tied')).toBe('https://a.tied.orb.local')
    expect(url('wild')).toBeUndefined()
    expect(url('unknown')).toBeUndefined()
    expect(mocks.run).toHaveBeenCalledWith('docker', expect.arrayContaining([
      'ps',
      '-a',
      '--filter',
      'label=dev.orbstack.domains',
    ]), '/repo', expect.anything())
  })

  it('does not list containers without OrbStack', async () => {
    engine({ system: 'Docker Desktop' })
    const url = await projectUrls('/repo')
    expect(url('shop')).toBeUndefined()
    expect(mocks.run).not.toHaveBeenCalledWith('docker', expect.arrayContaining(['ps']), expect.anything(), expect.anything())
  })
})
