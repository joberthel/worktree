import process from 'node:process'

export function reportError(error: unknown): string {
  process.exitCode = 1
  return error instanceof Error
    ? error.message
    : String(error)
}
