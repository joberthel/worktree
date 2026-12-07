import type { Environment, EnvironmentInfo, MainCheckout, Wt } from './cli.js'
import type { Repository } from './repositories.js'
import { describe, expect, it, vi } from 'vitest'
import { WtError } from './cli.js'
import { EnvironmentStore } from './store.js'

function repository(name: string): Repository {
  return {
    commonDir: `/code/${name}/.git`,
    realCommonDir: `/code/${name}/.git`,
    name,
    cwd: `/code/${name}`,
    folders: [`/code/${name}`],
  }
}

function environment(name: string): Environment {
  return {
    name,
    branch: name,
    path: `/code/worktrees/${name}`,
    status: 'ready',
    dockerStatus: 'running',
    projectName: `wt-${name}`,
    url: null,
  }
}

/** What `wt info --main` reports in a repository folder. */
function main(cwd: string): MainCheckout {
  return {
    path: cwd,
    branch: 'main',
    projectDirectory: cwd,
    projectName: null,
    configFiles: [],
    dockerStatus: 'missing',
    error: null,
    containers: [],
  }
}

async function mainOf(cwd: string) {
  return main(cwd)
}

/** A `wt info` for tests that do not expect it to run. */
async function noInfo(): Promise<EnvironmentInfo> {
  throw new Error('wt info was not expected')
}

/** A `wt ls` that answers only when the test resolves a call. */
function deferredList() {
  const calls: Array<{ cwd: string, resolve: (environments: Environment[]) => void }> = []
  const list = vi.fn<Wt['list']>(async cwd => new Promise((resolve) => {
    calls.push({ cwd, resolve })
  }))
  return { list, calls }
}

describe('environmentStore', () => {
  it('lists every repository before wt ls has answered', () => {
    const store = new EnvironmentStore({
      list: async () => [],
      info: noInfo,
      main: mainOf,
    })
    const shop = repository('shop')
    store.setRepositories([shop])
    expect(store.list()).toEqual([
      { repository: shop },
    ])
  })

  it('keeps what wt ls reports and tells its listeners', async () => {
    const list = vi.fn<Wt['list']>(async () => [
      environment('feature/login'),
    ])
    const store = new EnvironmentStore({ list, info: noInfo, main: mainOf })
    const listener = vi.fn()
    store.onDidChange(listener)
    const shop = repository('shop')
    store.setRepositories([shop])
    await store.refresh()
    expect(list).toHaveBeenCalledWith('/code/shop')
    expect(store.list()).toEqual([
      {
        repository: shop,
        environments: [
          environment('feature/login'),
        ],
        main: main('/code/shop'),
      },
    ])
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('keeps the error when wt ls fails', async () => {
    const error = new WtError('invalid_config', '.wt.yml is not valid YAML.')
    const store = new EnvironmentStore({
      list: async () => Promise.reject(error),
      info: noInfo,
      main: mainOf,
    })
    const shop = repository('shop')
    store.setRepositories([shop])
    await store.refresh()
    expect(store.list()).toEqual([
      {
        repository: shop,
        error,
        main: main('/code/shop'),
      },
    ])
  })

  it('keeps why wt info --main failed next to what wt ls reports', async () => {
    const error = new WtError('error', 'Cannot connect to the Docker daemon.')
    const store = new EnvironmentStore({
      list: async () => [],
      info: noInfo,
      main: async () => Promise.reject(error),
    })
    const shop = repository('shop')
    store.setRepositories([shop])
    await store.refresh()
    expect(store.list()).toEqual([
      { repository: shop, environments: [], main: error },
    ])
  })

  it('refreshes only the repository it is asked for', async () => {
    const list = vi.fn<Wt['list']>(async () => [])
    const store = new EnvironmentStore({ list, info: noInfo, main: mainOf })
    store.setRepositories([
      repository('shop'),
      repository('api'),
    ])
    await store.refresh('/code/api/.git')
    expect(list.mock.calls).toEqual([
      ['/code/api'],
    ])
  })

  it('runs wt ls once more when a refresh was asked for while one ran, and resolves once that run has answered', async () => {
    const { list, calls } = deferredList()
    const store = new EnvironmentStore({ list, info: noInfo, main: mainOf })
    store.setRepositories([
      repository('shop'),
    ])
    const first = store.refresh()
    const second = store.refresh()
    const third = store.refresh()
    expect(list).toHaveBeenCalledTimes(1)
    calls[0].resolve([])
    await first
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    const answered = vi.fn()
    void Promise.all([second, third]).then(answered)
    await Promise.resolve()
    expect(answered).not.toHaveBeenCalled()
    calls[1].resolve([
      environment('feature/login'),
    ])
    await Promise.all([second, third])
    expect(store.list()[0].environments).toEqual([
      environment('feature/login'),
    ])
    expect(list).toHaveBeenCalledTimes(2)
    const fourth = store.refresh()
    expect(list).toHaveBeenCalledTimes(3)
    calls[2].resolve([])
    await fourth
  })

  it('runs the waiting refresh even when the running one failed, and keeps refreshing', async () => {
    const { list, calls } = deferredList()
    const store = new EnvironmentStore({ list, info: noInfo, main: mainOf })
    store.setRepositories([
      repository('shop'),
    ])
    let fail = true
    store.onDidChange(() => {
      if (fail) {
        fail = false
        throw new Error('listener failed')
      }
    })
    const first = store.refresh()
    const waiting = store.refresh()
    calls[0].resolve([])
    await expect(first).rejects.toThrow('listener failed')
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    calls[1].resolve([
      environment('feature/login'),
    ])
    await expect(waiting).resolves.toBeUndefined()
    expect(store.list()[0].environments).toEqual([
      environment('feature/login'),
    ])
    const later = store.refreshEnvironments('/code/shop/.git', ['feature/login'])
    expect(list).toHaveBeenCalledTimes(3)
    calls[2].resolve([])
    await later
  })

  it('runs the waiting refresh with the repository as the workspace has it after a reload', async () => {
    const { list, calls } = deferredList()
    const store = new EnvironmentStore({ list, info: noInfo, main: mainOf })
    store.setRepositories([
      repository('shop'),
    ])
    const first = store.refresh()
    const waiting = store.refresh()
    const reloaded = repository('shop')
    store.setRepositories([reloaded])
    calls[0].resolve([])
    await first
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    calls[1].resolve([
      environment('feature/login'),
    ])
    await waiting
    expect(store.list()).toEqual([
      {
        repository: reloaded,
        environments: [
          environment('feature/login'),
        ],
        main: main('/code/shop'),
      },
    ])
    expect(store.list()[0].repository).toBe(reloaded)
  })

  it('leaves out the waiting refresh of a repository that left the workspace', async () => {
    const { list, calls } = deferredList()
    const store = new EnvironmentStore({ list, info: noInfo, main: mainOf })
    store.setRepositories([
      repository('shop'),
    ])
    const first = store.refresh()
    const waiting = store.refresh()
    store.setRepositories([])
    calls[0].resolve([])
    await Promise.all([first, waiting])
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('forgets what it loaded for a repository that was removed', async () => {
    const store = new EnvironmentStore({
      list: async cwd => [
        environment(cwd),
      ],
      info: noInfo,
      main: mainOf,
    })
    const shop = repository('shop')
    const api = repository('api')
    store.setRepositories([shop, api])
    await store.refresh()
    store.setRepositories([api])
    expect(store.list()).toEqual([
      {
        repository: api,
        environments: [
          environment('/code/api'),
        ],
        main: main('/code/api'),
      },
    ])
    store.setRepositories([shop, api])
    expect(store.list()[0]).toEqual({ repository: shop })
  })

  it('ignores an answer that arrives after its repository was removed', async () => {
    const { list, calls } = deferredList()
    const store = new EnvironmentStore({ list, info: noInfo, main: mainOf })
    const shop = repository('shop')
    store.setRepositories([shop])
    const refreshed = store.refresh()
    store.setRepositories([])
    calls[0].resolve([
      environment('feature/login'),
    ])
    await refreshed
    store.setRepositories([shop])
    expect(store.list()).toEqual([
      { repository: shop },
    ])
  })

  it('stops telling a listener that disposed of its subscription', () => {
    const store = new EnvironmentStore({
      list: async () => [],
      info: noInfo,
      main: mainOf,
    })
    const listener = vi.fn()
    store.onDidChange(listener).dispose()
    store.setRepositories([])
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('environmentStore info', () => {
  function info(name: string): EnvironmentInfo {
    return {
      name,
      branch: name,
      path: `/code/worktrees/${name}`,
      status: 'ready',
      projectName: `wt-${name}`,
      error: null,
      containers: [],
      volumes: {},
    }
  }

  function setup() {
    const list = vi.fn<Wt['list']>(async () => [])
    const details = vi.fn<Wt['info']>(async name => info(name))
    const store = new EnvironmentStore({ list, info: details, main: mainOf })
    const shop = repository('shop')
    const api = repository('api')
    store.setRepositories([shop, api])
    return { store, list, details, shop, api }
  }

  it('runs wt info once for an environment and keeps what it reports', async () => {
    const { store, details, shop } = setup()
    const [first, second] = await Promise.all([
      store.info(shop, 'feature/login'),
      store.info(shop, 'feature/login'),
    ])
    expect(first).toEqual(info('feature/login'))
    expect(second).toBe(first)
    await expect(store.info(shop, 'feature/login')).resolves.toBe(first)
    expect(details.mock.calls).toEqual([
      ['feature/login', '/code/shop'],
    ])
  })

  it('keeps why wt info failed', async () => {
    const error = new WtError('not_found', 'No managed worktree named feature/logn.')
    const details = vi.fn<Wt['info']>(async () => Promise.reject(error))
    const store = new EnvironmentStore({
      list: async () => [],
      info: details,
      main: mainOf,
    })
    const shop = repository('shop')
    store.setRepositories([shop])
    await expect(store.info(shop, 'feature/logn')).resolves.toBe(error)
    await expect(store.info(shop, 'feature/logn')).resolves.toBe(error)
    expect(details).toHaveBeenCalledTimes(1)
  })

  it('runs wt info again for the repositories it refreshes', async () => {
    const { store, details, shop, api } = setup()
    await store.info(shop, 'feature/login')
    await store.info(api, 'fix/auth')
    await store.refresh('/code/shop/.git')
    await store.info(shop, 'feature/login')
    await store.info(api, 'fix/auth')
    expect(details).toHaveBeenCalledTimes(3)
    await store.refresh()
    await store.info(shop, 'feature/login')
    await store.info(api, 'fix/auth')
    expect(details).toHaveBeenCalledTimes(5)
  })

  it('runs wt ls for the repository but wt info again only for the environments whose containers changed', async () => {
    const { store, list, details, shop } = setup()
    await store.info(shop, 'feature/login')
    await store.info(shop, 'fix/cart')
    await store.refreshEnvironments('/code/shop/.git', new Set(['feature/login']))
    expect(list.mock.calls).toEqual([
      ['/code/shop'],
    ])
    await store.info(shop, 'feature/login')
    await store.info(shop, 'fix/cart')
    expect(details.mock.calls.map(([name]) => name)).toEqual(['feature/login', 'fix/cart', 'feature/login'])
  })

  it('ignores environments of a repository that is not in the workspace', async () => {
    const { store, list } = setup()
    await store.refreshEnvironments('/code/other/.git', ['feature/login'])
    expect(list).not.toHaveBeenCalled()
  })

  it('does not keep wt info for a repository that has left the workspace', async () => {
    const { store, details, shop, api } = setup()
    store.setRepositories([api])
    await store.info(shop, 'feature/login')
    await store.info(shop, 'feature/login')
    expect(details).toHaveBeenCalledTimes(2)
  })

  it('forgets wt info of a repository that was removed and keeps it for the others', async () => {
    const { store, details, shop, api } = setup()
    await store.info(shop, 'feature/login')
    await store.info(api, 'fix/auth')
    store.setRepositories([api])
    store.setRepositories([shop, api])
    await store.info(shop, 'feature/login')
    await store.info(api, 'fix/auth')
    expect(details.mock.calls.map(([name]) => name)).toEqual(['feature/login', 'fix/auth', 'feature/login'])
  })
})
