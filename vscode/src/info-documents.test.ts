import type { Repository } from './repositories.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, FakeComponentsUri, resetFake } from '../test/vscode.js'
import { WtError } from './cli.js'
import { InfoDocuments, infoScheme } from './info-documents.js'

const shop: Repository = {
  commonDir: '/code/shop/.git',
  realCommonDir: '/code/shop/.git',
  name: 'shop',
  cwd: '/code/shop',
  folders: ['/code/shop'],
}

const details = [
  'Worktree  feature/login',
  'Branch    feature/login',
  'Status    ready',
  '',
  'Services',
  '  ● app  Up 2 hours (healthy)',
  '',
].join('\n')

function setup(text = vi.fn(async (_args: readonly string[], _cwd: string) => details)) {
  const documents = new InfoDocuments({ text })
  const provider = fake.contentProviders.get(infoScheme)
  return { documents, provider, text }
}

beforeEach(() => {
  resetFake()
})

describe('infoDocuments', () => {
  it('shows what wt info prints about an environment in a read-only editor named after the command', async () => {
    const { documents, provider, text } = setup()
    const changed = vi.fn()
    documents.onDidChange(changed)
    await documents.show(shop, 'feature/login')
    expect(text).toHaveBeenCalledWith(['info', 'feature/login'], '/code/shop')
    const uri = new FakeComponentsUri({ scheme: 'wt-info', path: '/feature/login', query: '/code/shop/.git' })
    expect(fake.executed).toEqual([
      {
        command: 'vscode.open',
        args: [uri, {}, 'wt info feature/login'],
      },
    ])
    expect(changed).toHaveBeenCalledWith(uri)
    expect(provider?.provideTextDocumentContent(uri)).toBe(details)
  })

  it('updates the document when it runs again, and keeps environments of different repositories apart', async () => {
    const text = vi.fn(async (_args: readonly string[], cwd: string) => `${cwd} ${text.mock.calls.length}`)
    const { documents, provider } = setup(text)
    await documents.show(shop, 'feature/login')
    await documents.show(shop, 'feature/login')
    await documents.show({ ...shop, commonDir: '/code/api/.git', cwd: '/code/api' }, 'feature/login')
    expect(provider?.provideTextDocumentContent(new FakeComponentsUri({ scheme: 'wt-info', path: '/feature/login', query: '/code/shop/.git' }))).toBe('/code/shop 2')
    expect(provider?.provideTextDocumentContent(new FakeComponentsUri({ scheme: 'wt-info', path: '/feature/login', query: '/code/api/.git' }))).toBe('/code/api 3')
  })

  it('asks to run Show Details again for a document it has no output for, such as one restored after a reload', () => {
    const { provider } = setup()
    expect(provider?.provideTextDocumentContent(new FakeComponentsUri({ scheme: 'wt-info', path: '/feature/login', query: '/code/shop/.git' })))
      .toBe('Run Show Details on feature/login in the Worktrees view to see what wt info prints about it.\n')
  })

  it('opens nothing when wt info fails', async () => {
    const error = new WtError('error', 'Worktree feature/gone is not managed by wt.')
    const { documents } = setup(vi.fn(async () => Promise.reject(error)))
    await expect(documents.show(shop, 'feature/gone')).rejects.toBe(error)
    expect(fake.executed).toEqual([])
  })

  it('stops providing documents when it is disposed', () => {
    const { documents } = setup()
    documents.dispose()
    expect(fake.contentProviders.has(infoScheme)).toBe(false)
  })
})
