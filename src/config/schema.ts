import { z } from 'zod'

const relativePath = z.string().min(1).transform(value => value.split('/').filter(part => part !== '.').join('/').replace(/\/+$/, '')).refine((value) => {
  if (value.startsWith('~') || value.startsWith('/') || value.includes('\\'))
    return false
  return value.split('/').every(part => part !== '..' && part.toLowerCase() !== '.git' && part !== '')
}, 'must be a normalized relative path without ..')
const hook = z.union([
  relativePath.meta({ description: 'Path to an executable, relative to the directory the hook runs in.' }),
  z.object({
    script: z.string().refine(value => value.trim().length > 0, 'must not be empty').meta({ description: 'Inline shell script run with /bin/sh. Start it with `set -eu` to stop at the first failure.' }),
  }).strict(),
])

function emptySection(input: unknown) {
  return input === null
    ? undefined
    : input
}

function hookGroup(description: string, beforeCreate: string) {
  return z.preprocess(emptySection, z.object({
    before_create: hook.optional().meta({ description: beforeCreate }),
    after_create: hook.optional().meta({ description: 'Runs after Docker Compose has started the services.' }),
  }).strict().optional()).meta({ description })
}

const host = z.object({
  path: z.string().min(1).refine(value => !value.startsWith('~'), 'use an absolute path or a path relative to this checkout').meta({ description: 'Root of the host checkout, absolute or relative to this checkout.' }),
  from: z.string().min(1).optional().meta({ description: 'Host ref to check out. Defaults to the host checkout\'s HEAD.' }),
}).strict()

/** Keys that a nested repository leaves to its host checkout's .wt.yml, with what they set. */
export const hostKeys = {
  worktrees: 'the worktree directory',
  volumes: 'how volumes are cloned',
}

export const configSchema = z.object({
  host: host.optional().meta({ description: 'Runs this repository inside the Docker environment of a host repository. Cannot be combined with `worktrees` or `volumes`.' }),
  worktrees: z.preprocess(emptySection, z.object({
    directory: z.string().min(1).refine(value => !value.startsWith('~'), 'use an absolute path or a path relative to the main checkout').default('../worktrees').meta({ description: 'Where worktrees are created, absolute or relative to the main checkout.' }),
  }).strict().default({ directory: '../worktrees' })).meta({ description: 'Worktree placement.' }),
  copy: z.preprocess(emptySection, z.array(relativePath).default([])).meta({ description: 'Relative files and directories copied from the source checkout into each new worktree. Entries must not overlap.' }),
  volumes: z.preprocess(emptySection, z.object({
    pause_source: z.boolean().default(false).meta({ description: 'Pauses the running containers that mount a source volume while `wt create` and `wt reset` copy the volumes, for a crash-consistent copy. These services do not respond until the copy has finished.' }),
  }).strict().default({ pause_source: false })).meta({ description: 'How the named Docker volumes of the source project are cloned.' }),
  hooks: z.preprocess(emptySection, z.object({
    worktree: hookGroup('Hooks that run in the new worktree, on `wt create` and again on `wt reset`.', 'Runs after the worktree, copied files, and cloned volumes are in place, before Docker Compose starts the services.'),
    source: hookGroup('Hooks that run in the source checkout, only on `wt create`.', 'Runs first, before the worktree is created, files are copied, and volumes are cloned.'),
  }).strict().default({})).meta({ description: 'Commands run by `wt create` and `wt reset`.' }),
}).strict().superRefine((config, ctx) => {
  const paths = new Set<string>()
  for (const path of config.copy) {
    const overlap = [...paths].find(previous => previous === path || path.startsWith(`${previous}/`) || previous.startsWith(`${path}/`))
    if (overlap !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['copy'],
        message: `overlapping paths: ${overlap} and ${path}`,
      })
    }
    paths.add(path)
  }
})

export type WtConfig = z.infer<typeof configSchema>
export type Hook = z.infer<typeof hook>

export function parseConfig(input: unknown): WtConfig {
  if (typeof input === 'object' && input !== null && 'host' in input) {
    for (const [key, setting] of Object.entries(hostKeys)) {
      if (key in input)
        throw new Error(`${key}: cannot be combined with host; the host checkout's .wt.yml sets ${setting}`)
    }
  }
  const result = configSchema.safeParse(input ?? {})
  if (!result.success)
    throw new Error(z.prettifyError(result.error))
  return result.data
}
