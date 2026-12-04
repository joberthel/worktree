import type { Environment, Wt } from './cli.js'
import type { Repository } from './repositories.js'
import { describe, expect, it, vi } from 'vitest'
import { WtError } from './cli.js'
import { EnvironmentStore } from './store.js'

function repository(name: string): Repository {
  return {
    commonDir: `/code/${name}/.git`,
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
    })
    const shop = repository('shop')
    store.setRepositories([shop])
    expect(store.list()).toEqual([
      { repository: shop },
    ])
    expect(store.empty).toBe(false)
  })

  it('keeps what wt ls reports and tells its listeners', async () => {
    const list = vi.fn<Wt['list']>(async () => [
      environment('feature/login'),
    ])
    const store = new EnvironmentStore({ list })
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
      },
    ])
    expect(store.empty).toBe(false)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('is empty once every repository has answered without an environment', async () => {
    const store = new EnvironmentStore({
      list: async () => [],
    })
    store.setRepositories([
      repository('shop'),
      repository('api'),
    ])
    await store.refresh()
    expect(store.empty).toBe(true)
  })

  it('keeps the error when wt ls fails', async () => {
    const error = new WtError('invalid_config', '.wt.yml is not valid YAML.')
    const store = new EnvironmentStore({
      list: async () => Promise.reject(error),
    })
    const shop = repository('shop')
    store.setRepositories([shop])
    await store.refresh()
    expect(store.list()).toEqual([
      { repository: shop, error },
    ])
    expect(store.empty).toBe(false)
  })

  it('refreshes only the repository it is asked for', async () => {
    const list = vi.fn<Wt['list']>(async () => [])
    const store = new EnvironmentStore({ list })
    store.setRepositories([
      repository('shop'),
      repository('api'),
    ])
    await store.refresh('/code/api/.git')
    expect(list.mock.calls).toEqual([
      ['/code/api'],
    ])
  })

  it('runs wt ls once more when a refresh was asked for while one ran', async () => {
    const { list, calls } = deferredList()
    const store = new EnvironmentStore({ list })
    store.setRepositories([
      repository('shop'),
    ])
    const first = store.refresh()
    const second = store.refresh()
    void store.refresh()
    expect(list).toHaveBeenCalledTimes(1)
    calls[0].resolve([])
    await Promise.all([first, second])
    expect(list).toHaveBeenCalledTimes(2)
    calls[1].resolve([
      environment('feature/login'),
    ])
    await vi.waitFor(() => expect(store.list()[0].environments).toEqual([
      environment('feature/login'),
    ]))
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('forgets what it loaded for a repository that was removed', async () => {
    const store = new EnvironmentStore({
      list: async cwd => [
        environment(cwd),
      ],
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
      },
    ])
    store.setRepositories([shop, api])
    expect(store.list()[0]).toEqual({ repository: shop })
  })

  it('ignores an answer that arrives after its repository was removed', async () => {
    const { list, calls } = deferredList()
    const store = new EnvironmentStore({ list })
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
    })
    const listener = vi.fn()
    store.onDidChange(listener).dispose()
    store.setRepositories([])
    expect(listener).not.toHaveBeenCalled()
  })
})
