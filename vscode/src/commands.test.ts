import type { Container, Environment } from './cli.js'
import type { EnvironmentNode, Node, ServiceNode, UrlNode, VolumeNode } from './tree.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { fake, resetFake } from '../test/vscode.js'
import { copiedMessageTimeout, registerCommands, urlOf } from './commands.js'

const environment: EnvironmentNode = {
  kind: 'environment',
  repository: {
    commonDir: '/code/shop/.git',
    name: 'shop',
    cwd: '/code/shop',
    folders: ['/code/shop'],
  },
  environment: { name: 'feature/login' } as Environment,
}

function service(urls: string[]): ServiceNode {
  return {
    kind: 'service',
    id: 'app',
    environment,
    container: { name: 'wt-1a2b3c-feature--login-app-1', service: 'app', urls } as Container,
    label: 'app',
  }
}

function url(value: string): UrlNode {
  return {
    kind: 'url',
    id: 'url',
    service: service([value]),
    url: value,
  }
}

const volume: VolumeNode = {
  kind: 'volume',
  id: 'volume',
  name: 'db-data',
  volume: 'wt-1a2b3c-feature--login-0f8e2c1a',
}

async function run(command: string, node?: Node) {
  await fake.commands.get(command)?.(node)
}

beforeEach(() => {
  resetFake()
  registerCommands()
})

describe('urlOf', () => {
  it('finds the URL of a URL row and the first URL of a service row', () => {
    expect(urlOf(url('https://feature--login.orb.local'))).toBe('https://feature--login.orb.local')
    expect(urlOf(service(['https://feature--login.orb.local', 'https://admin.feature--login.orb.local']))).toBe('https://feature--login.orb.local')
    expect(urlOf(service([]))).toBeUndefined()
    expect(urlOf(volume)).toBeUndefined()
    expect(urlOf(undefined)).toBeUndefined()
  })
})

describe('item commands', () => {
  it('opens the first URL of a service and the URL of a URL row in the browser', async () => {
    await run('wt.openUrl', service(['https://feature--login.orb.local', 'https://admin.feature--login.orb.local']))
    await run('wt.openInBrowser', url('http://admin.feature--login.orb.local'))
    await run('wt.openInBrowser', url('HTTPS://FEATURE--LOGIN.ORB.LOCAL'))
    expect(fake.opened).toEqual(['https://feature--login.orb.local', 'http://admin.feature--login.orb.local', 'HTTPS://FEATURE--LOGIN.ORB.LOCAL'])
  })

  it('opens only web URLs', async () => {
    await run('wt.openInBrowser', url('file:///etc/passwd'))
    await run('wt.openInBrowser', url('command:workbench.action.terminal.new'))
    await run('wt.openUrl', service([]))
    await run('wt.openUrl')
    expect(fake.opened).toEqual([])
  })

  it('copies the URL of a URL row and the Docker volume of a volume row, and names what it copied', async () => {
    await run('wt.copyUrl', url('https://feature--login.orb.local'))
    expect(fake.clipboard).toBe('https://feature--login.orb.local')
    await run('wt.copyVolumeName', volume)
    expect(fake.clipboard).toBe('wt-1a2b3c-feature--login-0f8e2c1a')
    expect(fake.statusBarMessages).toEqual([
      { text: 'Copied URL', timeout: copiedMessageTimeout },
      { text: 'Copied Docker volume', timeout: copiedMessageTimeout },
    ])
  })

  it('confirms a long value from a tooltip by its name only', async () => {
    const message = 'worktree.after_create hook failed (1):\nnpm ERR! missing script: seed\nnpm ERR! A complete log of this run can be found in /tmp/npm.log'
    await fake.commands.get('wt.copyToClipboard')?.(message, 'Message')
    await fake.commands.get('wt.copyToClipboard')?.('localhost:55001')
    expect(fake.clipboard).toBe('localhost:55001')
    expect(fake.statusBarMessages).toEqual([
      { text: 'Copied Message', timeout: copiedMessageTimeout },
      { text: 'Copied value', timeout: copiedMessageTimeout },
    ])
  })

  it('copies nothing without a row that has the value', async () => {
    await run('wt.copyVolumeName', url('https://feature--login.orb.local'))
    await run('wt.copyUrl')
    await fake.commands.get('wt.copyToClipboard')?.()
    expect(fake.clipboard).toBe('')
    expect(fake.statusBarMessages).toEqual([])
  })
})
