/*
 * A window that notices operations started outside it, over a store that
 * a test fills, and claims that windows share, for the tests of
 * `external.ts`.
 */

import type { Environment, EnvironmentInfo } from '../src/cli.js'
import type { OperationProcess } from '../src/operations.js'
import type { RepositoryState } from '../src/store.js'
import type { EnvironmentNode } from '../src/tree.js'
import { afterEach, beforeEach } from 'vitest'
import { internalCommands } from '../src/commands.js'
import { ExternalOperations, externalTitles } from '../src/external.js'
import { commandTarget } from '../src/markdown.js'
import { Operations } from '../src/operations.js'
import { TerminalRuns } from '../src/terminal-runs.js'
import { EventEmitter } from './events.js'
import { FakeProcess } from './runner.js'
import { environment, info, repository } from './tree.js'
import { fake, FakeLog, resetFake } from './vscode.js'

export const shop = repository('shop')
export const api = repository('api')
export const startedAt = '2026-12-04T10:00:00.000Z'
export const cloning = 'Cloning named Docker volumes (source containers paused)'

function createWorld() {
  return {
    time: Date.parse(startedAt) + 1000,
    states: [] as RepositoryState[],
    changed: new EventEmitter<undefined>(),
    /** The operations of the window, by environment name. */
    activities: new Map<string, string>(),
    /** What `wt info` reports, by environment name. */
    infos: new Map<string, EnvironmentInfo | Error>(),
    /** The claims of all windows. */
    claimed: new Set<string>(),
    /** While set, claims wait for it, as a slow file system would. */
    gate: undefined as Promise<void> | undefined,
    folders: ['/code/shop'],
    revealed: [] as EnvironmentNode[],
    /** What `wt ls` lists in a checkout of a repository that the window does not follow, by its folder. */
    listed: new Map<string, Environment[]>(),
    /** The folders that `wt ls` ran in. */
    listedIn: [] as string[],
    /** The processes that the operation runner of the window started, which stay running until a test ends them. */
    processes: [] as FakeProcess[],
    external: undefined as unknown as ExternalOperations,
    terminals: undefined as unknown as TerminalRuns,
    operations: undefined as unknown as Operations,
  }
}

/** What the tests set up and look at. Each test starts with a new one. */
export const world = createWorld()

/**
 * Opens a window whose own operations are `running`, by environment name,
 * and those that its operation runner runs. It follows the repositories that
 * `follows` takes, by default all that the test lists.
 */
export function setup(running = world.activities, follows = (_state: RepositoryState) => true) {
  const states = () => world.states.filter(follows)
  const operations = new Operations(() => 'wt', {
    refreshEnvironments: async () => {},
    list: states,
  }, new FakeLog() as never, () => {
    const child = new FakeProcess()
    world.processes.push(child)
    return child as unknown as OperationProcess
  })
  world.operations = operations
  world.terminals = new TerminalRuns(() => 'wt', () => world.time)
  world.external = new ExternalOperations({
    store: {
      list: states,
      onDidChange: world.changed.event,
      info: async (_repository, name) => world.infos.get(name) ?? info({ name }),
    },
    operations: {
      activity: (repository, name) => running.get(name) ?? operations.activity(repository, name),
      reportError: (title, error, context) => operations.reportError(title, error, context),
    },
    terminals: world.terminals,
    wt: {
      list: async (cwd) => {
        world.listedIn.push(cwd)
        const listed = world.listed.get(cwd)
        if (listed === undefined)
          throw new Error('wt ls failed')
        return listed
      },
    },
    claims: {
      claim: async (id) => {
        await world.gate
        if (world.claimed.has(id))
          return false
        world.claimed.add(id)
        return true
      },
    },
    workspace: {
      get folders() {
        return world.folders
      },
    },
    reveal: async (node) => {
      world.revealed.push(node)
    },
    now: () => world.time,
  })
}

beforeEach(() => {
  resetFake()
  Object.assign(world, createWorld())
  setup()
})

afterEach(() => {
  world.external.dispose()
  world.terminals.dispose()
})

export async function settled() {
  for (let round = 0; round < 5; round++)
    await new Promise(resolve => setImmediate(resolve))
}

/** Lists the environments of the repositories, as a refresh of the view does, and waits for the claims. */
export async function list(...environments: Environment[]) {
  world.states = [
    { repository: shop, environments },
  ]
  world.changed.fire(undefined)
  await settled()
}

export async function focus(focused: boolean) {
  fake.windowStates.fire({ focused })
  await settled()
}

export function claimOf(kind: 'progress' | 'result', name = 'feature/checkout', at = startedAt) {
  return JSON.stringify([kind, shop.commonDir, name, at])
}

/** The environment feature/checkout with a status, and a start time while it is busy. */
export function checkout(status: string | null, overrides: Partial<Environment> = {}) {
  const busy = status === 'creating' || status === 'resetting' || status === 'removing'
  return environment({
    name: 'feature/checkout',
    branch: 'feature/checkout',
    path: '/code/worktrees/feature--checkout',
    url: 'https://feature--checkout.orb.local',
    status,
    step: null,
    startedAt: busy
      ? startedAt
      : null,
    ...overrides,
  })
}

/** The Show in Sidebar link of a progress notification. */
export function link(name = 'feature/checkout') {
  return `[${externalTitles.showInSidebar}](${commandTarget(internalCommands.showEnvironment, [shop.commonDir, name])})`
}

/** The notification that feature/checkout is ready. */
export const ready = {
  severity: 'information',
  message: 'feature/checkout is ready at https://feature--checkout.orb.local',
  items: ['Open in New Window', 'Open URL'],
}
