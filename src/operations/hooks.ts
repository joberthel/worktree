import type { Hook } from '../config/schema.js'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import { run } from './process.js'

export async function validateHook(hook: Hook, root: string) {
  if (typeof hook === 'string')
    await access(resolve(root, hook), constants.X_OK)
}

export async function runHook(hook: Hook, cwd: string, env: NodeJS.ProcessEnv) {
  if (typeof hook === 'string')
    return run(resolve(cwd, hook), [], cwd, env, true)
  return run('/bin/sh', ['-c', hook.script], cwd, env, true)
}
