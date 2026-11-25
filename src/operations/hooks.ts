import type { Hook } from '../config/schema.js'
import type { ProcessOutputHandler } from './process.js'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import { run } from './process.js'

export async function validateHook(hook: Hook, root: string) {
  if (typeof hook === 'string')
    await access(resolve(root, hook), constants.X_OK)
}

export async function runHook(hook: Hook, cwd: string, env: NodeJS.ProcessEnv, onOutput?: ProcessOutputHandler) {
  const command = typeof hook === 'string'
    ? resolve(cwd, hook)
    : '/bin/sh'
  const args = typeof hook === 'string'
    ? []
    : ['-c', hook.script]
  return onOutput === undefined
    ? run(command, args, cwd, env, true)
    : run(command, args, cwd, env, false, onOutput)
}
