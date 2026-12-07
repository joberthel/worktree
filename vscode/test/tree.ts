/*
 * Environments, a store and a tree over them, for the tests of the
 * Worktrees view.
 */

import type { Container, Environment, EnvironmentInfo, MainCheckout } from '../src/cli.js'
import type { Repository } from '../src/repositories.js'
import type { EnvironmentNode } from '../src/tree.js'
import { expect, vi } from 'vitest'
import { EnvironmentStore } from '../src/store.js'
import { EnvironmentTree } from '../src/tree.js'
import { fakeOperations } from './operations.js'
import { MarkdownString } from './vscode.js'

export function repository(name: string): Repository {
  return {
    commonDir: `/code/${name}/.git`,
    realCommonDir: `/code/${name}/.git`,
    name,
    cwd: `/code/${name}`,
    folders: [`/code/${name}`, `/code/worktrees/${name}`],
  }
}

export function environment(overrides: Partial<Environment> = {}): Environment {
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

export function container(overrides: Partial<Container> = {}): Container {
  return {
    name: 'wt-1a2b3c-feature--login-app-1',
    service: 'app',
    number: 1,
    oneOff: false,
    state: 'running',
    status: 'Up 2 hours (healthy)',
    hostname: 'app.wt-1a2b3c-feature--login.orb.local',
    urls: ['https://feature--login.orb.local', 'https://admin.feature--login.orb.local'],
    ports: [
      {
        hostIp: '0.0.0.0',
        hostPort: 55001,
        containerPort: 80,
        protocol: 'tcp',
        address: 'localhost:55001',
      },
    ],
    ...overrides,
  }
}

export function info(overrides: Partial<EnvironmentInfo> = {}): EnvironmentInfo {
  return {
    name: 'feature/login',
    branch: 'feature/login',
    path: '/code/worktrees/feature--login',
    status: 'ready',
    projectName: 'wt-1a2b3c-feature--login',
    error: null,
    containers: [
      container(),
      container({
        name: 'wt-1a2b3c-feature--login-database-1',
        service: 'database',
        hostname: null,
        urls: [],
        ports: [],
      }),
    ],
    volumes: {
      'db-data': 'wt-1a2b3c-feature--login-0f8e2c1a',
    },
    ...overrides,
  }
}

/** What `wt info --main` reports about the main checkout of the shop, with its project running. */
export function mainCheckout(overrides: Partial<MainCheckout> = {}): MainCheckout {
  return {
    path: '/code/shop',
    branch: 'main',
    projectDirectory: '/code/shop',
    projectName: 'shop',
    configFiles: ['/code/shop/compose.yml'],
    dockerStatus: 'running',
    error: null,
    containers: [
      container({
        name: 'shop-app-1',
        hostname: 'app.shop.orb.local',
        urls: ['https://shop.orb.local'],
        status: 'Up 3 days',
      }),
    ],
    ...overrides,
  }
}

/**
 * A `wt info --main` that leaves the main checkout out, as the store does
 * until `wt info --main` has answered, for the tests that are about the
 * environments only.
 */
export async function noMain(): Promise<MainCheckout> {
  return undefined as unknown as MainCheckout
}

/**
 * A tree over a store whose `wt ls` answers from `results`, by repository
 * folder, whose `wt info` answers from `infos`, by environment name, and
 * whose `wt info --main` answers from `mains`, by repository folder. A
 * repository without an answer in `mains` has no row of its main checkout.
 */
export async function treeFor(results: Record<string, Environment[] | Error>, folders: string[] = [], infos: Record<string, EnvironmentInfo | Error> = {}, mains: Record<string, MainCheckout | Error> = {}) {
  const details = vi.fn(async (name: string) => {
    const result = infos[name]
    if (result instanceof Error)
      throw result
    return result
  })
  const store = new EnvironmentStore({
    list: async (cwd) => {
      const result = results[cwd]
      if (result instanceof Error)
        throw result
      return result
    },
    info: details,
    main: async (cwd) => {
      const result = mains[cwd]
      if (result instanceof Error)
        throw result
      return result ?? noMain()
    },
  })
  store.setRepositories(Object.keys(results).map(cwd => repository(cwd.split('/').at(-1) as string)))
  await store.refresh()
  const operations = fakeOperations()
  return {
    store,
    details,
    operations,
    tree: new EnvironmentTree(store, () => folders, operations),
  }
}

/** A tree with one environment and what `wt info` reports for it. */
export async function environmentTree(details: EnvironmentInfo | Error = info(), overrides: Partial<Environment> = {}) {
  const setup = await treeFor({
    '/code/shop': [
      environment(overrides),
    ],
  }, [], { 'feature/login': details })
  const [node] = await setup.tree.getChildren()
  return { ...setup, node: node as EnvironmentNode }
}

/** The Markdown of an item's tooltip. */
export function markdown(item: { tooltip?: unknown }) {
  expect(item.tooltip).toBeInstanceOf(MarkdownString)
  return (item.tooltip as MarkdownString).value
}
