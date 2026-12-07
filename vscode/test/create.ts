/*
 * Create Environment with a fake operation runner, store and Git, for the
 * tests of create.ts.
 */

import type { Environment } from '../src/cli.js'
import type { CreateContext } from '../src/create.js'
import type { OperationOutcome, OperationRequest } from '../src/operations.js'
import type { Repository } from '../src/repositories.js'
import type { RepositoryState } from '../src/store.js'
import type { EnvironmentNode } from '../src/tree.js'
import type { FakeQuickInput } from './vscode.js'
import { expect, vi } from 'vitest'
import { itemCommands } from '../src/commands.js'
import { registerCreateCommand } from '../src/create.js'
import { fake, resetFake } from './vscode.js'

export const shop: Repository = {
  commonDir: '/code/shop/.git',
  realCommonDir: '/code/shop/.git',
  name: 'shop',
  cwd: '/code/shop',
  folders: ['/code/shop'],
}
export const api: Repository = {
  commonDir: '/code/api/.git',
  realCommonDir: '/code/api/.git',
  name: 'api',
  cwd: '/code/api',
  folders: ['/code/api'],
}

export function environment(name: string, overrides: Partial<Environment> = {}): Environment {
  return {
    name,
    branch: name,
    path: `/code/worktrees/${name.replace('/', '--')}`,
    status: 'ready',
    dockerStatus: 'running',
    projectName: `wt-1a2b3c-${name.replace('/', '--')}`,
    url: null,
    ...overrides,
  }
}

export const refs = [
  'refs/heads/main\t/code/shop',
  'refs/heads/feature/login\t',
  'refs/remotes/origin/HEAD\t',
  'refs/remotes/origin/feature/cart\t',
  'refs/tags/v1.0.0\t',
  'refs/notes/commits\t',
  '',
].join('\n')

/** What the store lists, what wt create ends with, and what Git answers, which each test can change. */
export const world = {
  states: [] as RepositoryState[],
  /** The world.states world.after `wt create` has run. */
  after: undefined as RepositoryState[] | undefined,
  /** The world.states once Create Environment has refreshed the repository, to see whether its main project runs. */
  refreshed: undefined as RepositoryState[] | undefined,
  /** Whether an operation on the main project was running, for each time Create Environment asks, which it then waits for. */
  settled: [] as boolean[],
  outcome: { status: 'completed', result: {} } as OperationOutcome<unknown>,
  git: {} as Record<string, string | Error>,
}

export function setup() {
  const run = vi.fn(async (_request: OperationRequest) => {
    if (world.after !== undefined)
      world.states = world.after
    return world.outcome
  })
  const context: CreateContext = {
    operations: {
      run,
      settled: vi.fn(async () => world.settled.shift() ?? false),
    },
    store: {
      list: () => world.states,
      refreshEnvironments: vi.fn(async () => {
        if (world.refreshed !== undefined)
          world.states = world.refreshed
      }),
    },
    exec: vi.fn(async (_file: string, args: readonly string[], cwd: string) => {
      const answer = world.git[`${cwd} ${args[0]}`]
      if (answer === undefined || answer instanceof Error)
        throw answer ?? new Error(`unexpected git ${args.join(' ')}`)
      return { stdout: answer, stderr: '' }
    }),
    reveal: vi.fn(async (_node: EnvironmentNode) => {}),
  }
  registerCreateCommand(context)
  return { context, run }
}

/** Answers each shown input in turn with the next action. */
export function script(...actions: Array<(input: FakeQuickInput) => unknown>) {
  fake.quickInput = (input) => {
    const action = actions.shift()
    if (action === undefined)
      throw new Error(`No action for ${input.title} ${input.placeholder ?? input.prompt}`)
    void action(input)
  }
}

/** Types a name and presses Enter. */
export function enter(name: string) {
  return (input: FakeQuickInput) => {
    input.type(name)
    input.accept()
  }
}

/** Picks the item with this label once the items have arrived. */
export function choose(label: string) {
  return async (input: FakeQuickInput) => {
    await vi.waitFor(() => expect(input.busy).toBe(false))
    input.choose(label)
  }
}

export async function create(...args: unknown[]) {
  await fake.commands.get(itemCommands.createEnvironment)?.(...args)
}

/** Forgets what the previous test set up, and lists one environment of shop. */
export function resetWorld() {
  resetFake()
  world.states = [
    {
      repository: shop,
      environments: [
        environment('feature/login'),
      ],
    },
  ]
  world.after = undefined
  world.refreshed = undefined
  world.settled = []
  world.outcome = { status: 'completed', result: {} }
  world.git = {
    '/code/shop symbolic-ref': 'main\n',
    '/code/shop for-each-ref': refs,
  }
}
