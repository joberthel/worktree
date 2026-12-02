import type { ChildProcess } from 'node:child_process'
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'
import { constants } from 'node:os'
import process from 'node:process'
import { WtError } from '../errors.js'

export type ProcessOutputHandler = (chunk: string, stream: 'stdout' | 'stderr') => void

interface ProcessOptions {
  env?: NodeJS.ProcessEnv
  inherit?: boolean
  onOutput?: ProcessOutputHandler
  timeout?: number
}

const operationSignal = new AsyncLocalStorage<AbortSignal>()

export async function withOperationSignal<T>(signal: AbortSignal, operation: () => Promise<T>) {
  return operationSignal.run(signal, operation)
}

export async function withoutOperationSignal<T>(operation: () => Promise<T>) {
  return operationSignal.exit(operation)
}

export function currentSignal() {
  return operationSignal.getStore()
}

export function checkInterrupted() {
  operationSignal.getStore()?.throwIfAborted()
}

export class ProcessFailure extends WtError {
  readonly exitCode: number

  constructor(command: string, operation: string, code: number | null, signal: NodeJS.Signals | null, stderr: string) {
    super('command_failed', `${command} ${operation} failed (${signal ?? code})${stderr
      ? `: ${stderr}`
      : ''}`)
    this.exitCode = signal
      ? 128 + constants.signals[signal]
      : code ?? 1
  }
}

export async function run(command: string, args: string[], cwd: string, options: ProcessOptions = {}): Promise<string> {
  const { env = process.env, inherit = false, onOutput, timeout } = options
  const signal = operationSignal.getStore()
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      detached: !inherit,
      stdio: inherit
        ? 'inherit'
        : ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let drain: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    const { stop, cancel: cancelKill } = processStopper(child, inherit)
    const abort = () => {
      const reason = signal?.reason as { signal?: NodeJS.Signals }
      // An inherited terminal delivers SIGINT directly to the foreground group.
      if (!inherit || !process.stdin.isTTY || reason?.signal !== 'SIGINT')
        stop(reason?.signal ?? 'SIGTERM')
    }
    const deadline = timeout === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true
          stop('SIGTERM')
        }, timeout)
    signal?.addEventListener('abort', abort, { once: true })
    const cleanup = () => {
      signal?.removeEventListener('abort', abort)
      clearTimeout(deadline)
      cancelKill()
      clearTimeout(drain)
    }

    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
      onOutput?.(chunk, 'stdout')
    })
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk
      onOutput?.(chunk, 'stderr')
    })
    child.once('exit', () => {
      // Background jobs can inherit these pipes after the command itself exits.
      if (!inherit) {
        drain = setTimeout(() => {
          child.stdout?.destroy()
          child.stderr?.destroy()
        }, 100)
      }
    })
    child.once('error', (error) => {
      cleanup()
      reject(error)
    })
    child.once('close', (code, killedBy) => {
      cleanup()
      if (signal?.aborted)
        reject(signal.reason)
      else if (timedOut)
        reject(new Error(`${command} ${args[0] ?? ''} timed out after ${timeout} ms.`))
      else if (code === 0)
        resolve(stdout.trim())
      else
        reject(new ProcessFailure(command, args[0] ?? '', code, killedBy, stderr.trim()))
    })
  })
}

function processStopper(child: ChildProcess, inherit: boolean) {
  let killTimer: ReturnType<typeof setTimeout> | undefined
  const kill = (reason: NodeJS.Signals) => {
    if (child.pid === undefined)
      return
    try {
      process.kill(inherit
        ? child.pid
        : -child.pid, reason)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
        throw error
    }
  }
  return {
    stop: (reason: NodeJS.Signals) => {
      kill(reason)
      killTimer ??= setTimeout(kill, 3000, 'SIGKILL')
    },
    cancel: () => clearTimeout(killTimer),
  }
}
