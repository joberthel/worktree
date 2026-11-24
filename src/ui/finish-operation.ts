import type { useApp } from 'ink'
import type { Dispatch, SetStateAction } from 'react'
import process from 'node:process'
import { reportError } from './report-error.js'

type InkApp = ReturnType<typeof useApp>

export async function runAndExit<T>(app: InkApp, operation: () => Promise<T>, success: (value: T) => string, failure: string) {
  let message: string
  try {
    message = success(await operation())
  }
  catch (error) {
    process.exitCode = 1
    message = `${failure}: ${reportError(error)}`
  }
  app.exit()
  process.stdout.write(`${message}\n`)
}

export async function finishOperation<T, Message = string>(app: InkApp, setMessage: Dispatch<SetStateAction<Message>>, operation: () => Promise<T>, success: (value: T) => Message, failure: string | ((error: unknown) => Message)) {
  let message: Message
  try {
    message = success(await operation())
  }
  catch (error) {
    process.exitCode = 1
    message = typeof failure === 'string'
      ? `${failure}: ${reportError(error)}` as Message
      : failure(error)
  }
  setMessage(message)
  await app.waitUntilRenderFlush()
  app.exit()
  process.stdout.write(`${Array.isArray(message)
    ? message.join('\n')
    : String(message)}\n`)
}
