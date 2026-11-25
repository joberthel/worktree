import { spawn } from 'node:child_process'
import process from 'node:process'

export type ProcessOutputHandler = (chunk: string, stream: 'stdout' | 'stderr') => void

export async function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env, inherit = false, onOutput?: ProcessOutputHandler): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: inherit
        ? 'inherit'
        : ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const forwardInterrupt = () => child.kill('SIGINT')
    const forwardTerminate = () => child.kill('SIGTERM')
    const cleanup = () => {
      process.off('SIGINT', forwardInterrupt)
      process.off('SIGTERM', forwardTerminate)
    }
    process.once('SIGINT', forwardInterrupt)
    process.once('SIGTERM', forwardTerminate)
    if (!inherit) {
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk
        onOutput?.(chunk, 'stdout')
      })
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        stderr += chunk
        onOutput?.(chunk, 'stderr')
      })
    }
    child.once('error', (error) => {
      cleanup()
      reject(error)
    })
    child.once('close', (code, signal) => {
      cleanup()
      if (code === 0) {
        resolve(stdout.trim())
        return
      }
      reject(new Error(`${command} ${args[0] ?? ''} failed${signal
        ? ` (${signal})`
        : ` (${code})`}: ${stderr.trim()}`))
    })
  })
}
