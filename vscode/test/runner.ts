/*
 * The operation runner with a fake wt process that a test controls, for the
 * tests of operations.ts.
 */

import type * as vscode from 'vscode'
import type { OperationProcess, OperationRequest } from '../src/operations.js'
import type { Repository } from '../src/repositories.js'
import type { RepositoryState } from '../src/store.js'
import { EventEmitter } from 'node:events'
import { vi } from 'vitest'
import { Operations } from '../src/operations.js'
import { FakeLog } from './vscode.js'

/** A stream that emits what a test writes to it, right away. */
export class FakeStream extends EventEmitter {
  encoding?: string

  setEncoding(encoding: string) {
    this.encoding = encoding
    return this
  }
}

/** A wt process that a test controls. */
export class FakeProcess extends EventEmitter {
  readonly stdout = new FakeStream()
  readonly stderr = new FakeStream()
  killed = 0

  kill() {
    this.killed++
    return true
  }

  /** Prints progress, as wt does on stderr without a terminal. */
  progress(text: string) {
    this.stderr.emit('data', text)
  }

  /** Prints `stdout` and exits with `code`. */
  exit(code: number | null, stdout = '') {
    if (stdout !== '')
      this.stdout.emit('data', stdout)
    this.emit('close', code, code === null
      ? 'SIGKILL'
      : null)
  }
}

export const shop: Repository = {
  commonDir: '/code/shop/.git',
  realCommonDir: '/code/shop/.git',
  name: 'shop',
  cwd: '/code/shop',
  folders: ['/code/shop'],
}

export function stop(name = 'feature/login'): OperationRequest {
  return {
    repository: shop,
    name,
    args: ['stop', name],
    title: `Stopping ${name}`,
    activity: 'stopping',
  }
}

/** What wt prints on stdout when a command that changed an environment completed. */
export function completed(name = 'feature/login') {
  return `${JSON.stringify({
    name,
    action: 'stop',
    completed: true,
    status: 'ready',
    containers: [],
  }, null, 2)}\n`
}

/** What wt prints on stdout when a command failed. */
export function failure(code: string, message: string) {
  return `${JSON.stringify({
    error: { code, message },
  })}\n`
}

export function setup({ spawn = undefined as ((file: string, args: readonly string[], cwd: string) => OperationProcess) | undefined } = {}) {
  const processes: FakeProcess[] = []
  const spawnProcess = vi.fn(spawn ?? ((_file: string, _args: readonly string[], _cwd: string) => {
    const child = new FakeProcess()
    processes.push(child)
    return child as unknown as OperationProcess
  }))
  const store = {
    refreshEnvironments: vi.fn(async (_commonDir: string, _names: Iterable<string>) => {}),
    /** What the store lists, which tests of linked worktrees set. */
    states: [] as RepositoryState[],
    list: () => store.states,
  }
  const log = new FakeLog()
  const operations = new Operations(() => '/usr/local/bin/wt', store, log as unknown as vscode.LogOutputChannel, spawnProcess)
  return {
    operations,
    processes,
    spawnProcess,
    store,
    log,
  }
}
