import type { Environment, EnvironmentInfo, Wt } from './cli.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeOperations } from '../test/operations.js'
import { copyButton, folderLink } from '../test/tooltips.js'
import { commands, fake, MarkdownString, resetFake, StatusBarAlignment } from '../test/vscode.js'
import { currentEnvironmentKey, EnvironmentStatus, statusPriority } from './status.js'
import { EnvironmentStore } from './store.js'
import { EnvironmentTree } from './tree.js'

function environment(overrides: Partial<Environment> = {}): Environment {
  return {
    name: 'feature/login',
    branch: 'feature/login',
    path: '/code/worktrees/feature--login',
    status: 'ready',
    dockerStatus: 'running',
    projectName: 'wt-1a2b3c-feature--login',
    url: 'https://feature--login.orb.local',
    ...overrides,
  }
}

function info(overrides: Partial<EnvironmentInfo> = {}): EnvironmentInfo {
  return {
    name: 'feature/login',
    branch: 'feature/login',
    path: '/code/worktrees/feature--login',
    status: 'failed',
    projectName: 'wt-1a2b3c-feature--login',
    error: 'worktree.after_create hook failed (1): npm ERR! missing script: seed',
    host: null,
    containers: [],
    volumes: {},
    ...overrides,
  }
}

/** What `wt ls` reports. Tests change it and refresh the store. */
let environments: Environment[]

async function setup(folders: string[] = ['/code/worktrees/feature--login'], details = vi.fn<Wt['info']>(async () => Promise.reject(new Error('wt info was not expected')))) {
  const store = new EnvironmentStore({
    list: async () => environments,
    info: details,
  })
  store.setRepositories([
    {
      commonDir: '/code/shop/.git',
      name: 'shop',
      cwd: '/code/shop',
      folders: ['/code/shop'],
    },
  ])
  await store.refresh()
  const operations = fakeOperations()
  const tree = new EnvironmentTree(store, () => folders, operations)
  const status = new EnvironmentStatus(tree, store)
  const [item] = fake.statusBarItems
  return {
    store,
    details,
    operations,
    tree,
    status,
    item,
  }
}

/** The Markdown of the item's tooltip. */
function tooltipOf(item: { tooltip?: unknown }) {
  return (item.tooltip as MarkdownString).value
}

beforeEach(() => {
  resetFake()
  environments = [
    environment({ name: 'fix/cart', path: '/code/worktrees/fix--cart', url: null }),
    environment(),
  ]
})

describe('environmentStatus', () => {
  it('shows the environment of this window with the icon of its state, its name, and the host of its URL', async () => {
    const { item } = await setup()
    expect(item).toMatchObject({
      id: 'wt.environment',
      alignment: StatusBarAlignment.Left,
      priority: statusPriority,
      name: 'wt Environment',
      text: '$(circle-filled) feature/login · feature--login.orb.local',
      accessibilityInformation: { label: 'feature/login, running, feature--login.orb.local' },
      command: { command: 'wt.reveal', title: 'Reveal in Worktrees View' },
      visible: true,
    })
    expect(fake.contexts.get(currentEnvironmentKey)).toBe('environment.running.path.url.current')
  })

  it('has a tooltip with the details and links of the environment', async () => {
    const { item } = await setup()
    expect(item.tooltip).toBeInstanceOf(MarkdownString)
    const { value } = item.tooltip as MarkdownString
    expect(value).toContain('**feature/login**\n\n')
    expect(value).toContain('State:&nbsp;running')
    expect(value).toContain(`[/code/worktrees/feature--login](${folderLink('/code/worktrees/feature--login')})`)
    expect(value).toContain('[https://feature--login.orb.local](https://feature--login.orb.local)')
  })

  it('leaves out what wt info reports, and does not run it, while the environment has not failed', async () => {
    const { item, details } = await setup()
    expect(tooltipOf(item)).not.toContain('Error:')
    expect(details).not.toHaveBeenCalled()
  })

  it('shows why the setup of the environment of this window failed, once wt info has answered', async () => {
    environments = [
      environment({ status: 'failed', dockerStatus: 'missing' }),
    ]
    const { item, details } = await setup(undefined, vi.fn<Wt['info']>(async () => info()))
    expect(item.text).toBe('$(error) feature/login · feature--login.orb.local')
    expect(details).toHaveBeenCalledWith('feature/login', '/code/shop')
    await vi.waitFor(() => expect(tooltipOf(item)).toContain(copyButton(info().error as string, 'Error')))
    expect(tooltipOf(item)).toContain('State:&nbsp;failed')
  })

  it('leaves out a wt info that answers after the environment changed or the item was disposed', async () => {
    environments = [
      environment({ status: 'failed', dockerStatus: 'missing' }),
    ]
    const answers: Array<(result: EnvironmentInfo) => void> = []
    const details = vi.fn<Wt['info']>(async () => new Promise((resolve) => {
      answers.push(resolve)
    }))
    const { item, store, status } = await setup(undefined, details)
    environments = [
      environment({ dockerStatus: 'stopped' }),
    ]
    await store.refresh()
    answers[0](info())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(tooltipOf(item)).toContain('State:&nbsp;stopped')
    expect(tooltipOf(item)).not.toContain('Error:')
    environments = [
      environment({ status: 'failed', dockerStatus: 'missing' }),
    ]
    await store.refresh()
    status.dispose()
    answers[1](info())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(tooltipOf(item)).not.toContain('Error:')
  })

  it('is hidden while the window has no environment', async () => {
    const { item, store } = await setup(['/code/shop'])
    expect(item.visible).toBe(false)
    expect(fake.contexts.has(currentEnvironmentKey)).toBe(true)
    expect(fake.contexts.get(currentEnvironmentKey)).toBeUndefined()
    environments = []
    await store.refresh()
    expect(item.visible).toBe(false)
  })

  it('follows the state of the environment and the operations of this window', async () => {
    const { item, store, operations } = await setup()
    operations.set('feature/login', 'stopping')
    expect(item.text).toBe('$(loading~spin) feature/login · feature--login.orb.local')
    expect(fake.contexts.get(currentEnvironmentKey)).toBe('environment.busy.path.url.current.operating')
    expect((item.tooltip as MarkdownString).value).toContain('State:&nbsp;stopping')
    environments = [
      environment({ dockerStatus: 'stopped' }),
    ]
    operations.set('feature/login')
    await store.refresh()
    expect(item.text).toBe('$(circle-outline) feature/login · feature--login.orb.local')
    expect(fake.contexts.get(currentEnvironmentKey)).toBe('environment.stopped.path.url.current')
    environments = []
    await store.refresh()
    expect(item.visible).toBe(false)
    expect(fake.contexts.get(currentEnvironmentKey)).toBeUndefined()
  })

  it('sets the context key only when it changes', async () => {
    const setContext = vi.spyOn(commands, 'executeCommand')
    const { store } = await setup()
    await store.refresh()
    await store.refresh()
    expect(setContext.mock.calls.filter(([command]) => command === 'setContext')).toEqual([
      ['setContext', currentEnvironmentKey, 'environment.running.path.url.current'],
    ])
    setContext.mockRestore()
  })

  it('removes the item when it is disposed and stops following the view', async () => {
    const { item, status, store } = await setup()
    status.dispose()
    expect(item.disposed).toBe(true)
    environments = [
      environment({ dockerStatus: 'stopped' }),
    ]
    await store.refresh()
    expect(item.text).toBe('$(circle-filled) feature/login · feature--login.orb.local')
  })
})
