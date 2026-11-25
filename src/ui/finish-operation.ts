import type { useApp } from 'ink'
import type { ProgressReporter } from '../operations/progress.js'
import process from 'node:process'
import { formatStatus } from './format-status.js'
import { reportError } from './report-error.js'

type InkApp = ReturnType<typeof useApp>
export interface CommandOutput { message: string, variant?: 'success' | 'info' | 'warning' | 'plain' }
type Output = string | CommandOutput
type Operation<T> = (progress: ProgressReporter) => Promise<T>

function writeOutput(output: Output, variant: 'success' | 'error') {
  const normalized = typeof output === 'string'
    ? { message: output, variant }
    : { variant, ...output }
  const stream = variant === 'error'
    ? process.stderr
    : process.stdout
  stream.write(`${formatStatus(normalized.message, normalized.variant)}\n`)
}

export async function finishOperation<T>(app: InkApp, operation: Operation<T>, success: (value: T) => Output, failure: string | ((error: unknown) => Output), progress: ProgressReporter) {
  let output: Output
  let variant: 'success' | 'error' = 'success'
  try {
    output = success(await operation(progress))
  }
  catch (error) {
    process.exitCode = 1
    variant = 'error'
    output = typeof failure === 'string'
      ? `${failure}: ${reportError(error)}`
      : failure(error)
  }
  await app.waitUntilRenderFlush()
  app.exit()
  writeOutput(output, variant)
}

export async function runAndExit<T>(app: InkApp, operation: Operation<T>, success: (value: T) => Output, failure: string, progress: ProgressReporter) {
  return finishOperation(app, operation, success, failure, progress)
}
