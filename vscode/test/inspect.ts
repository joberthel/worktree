/*
 * The inspect commands registered against stand-ins for the store, the
 * terminals and the details documents, for the tests of logs, shells,
 * Compose commands and details.
 */

import type { Container, EnvironmentInfo } from '../src/cli.js'
import type { ComposeTarget } from '../src/details.js'
import type { InspectContext } from '../src/inspect.js'
import type { ErrorContext } from '../src/operations.js'
import type { InfoResult } from '../src/store.js'
import type { TerminalCommand } from '../src/terminals.js'
import type { EnvironmentNode, Node, ServiceNode } from '../src/tree.js'
import { vi } from 'vitest'
import { registerInspectCommands } from '../src/inspect.js'
import { environment, repository } from './tree.js'
import { fake } from './vscode.js'

/** The environment feature/login of the repository shop. */
export const login: EnvironmentNode = {
  kind: 'environment',
  repository: repository('shop'),
  environment: environment(),
}

/** A service row of feature/login. */
export function serviceRow(container: Container, label: string, target: ComposeTarget | undefined): ServiceNode {
  return {
    kind: 'service',
    id: `${login.repository.commonDir}::feature/login::service::${container.name}`,
    environment: login,
    container,
    label,
    target,
  }
}

/** Registers the inspect commands. `wt info` answers with `details`, and the commands of a row act on the environment `choose` picks without one. */
export function inspect(details: EnvironmentInfo | Error) {
  const context = {
    choose: vi.fn(async (_command: string): Promise<EnvironmentNode | undefined> => undefined),
    info: vi.fn(async (): Promise<InfoResult> => details),
    terminals: {
      run: vi.fn((_command: TerminalCommand) => {}),
    },
    documents: {
      show: vi.fn(async () => {}),
    },
    reportError: vi.fn((_title: string, _error: Error, _context: ErrorContext) => {}),
  } satisfies InspectContext
  registerInspectCommands(context)
  return context
}

/** Runs a command as VS Code does: from a row with its node, or from the Command Palette without one. */
export async function run(command: string, node?: Node) {
  await fake.commands.get(command)?.(node)
}
