import { z } from 'zod'

const relativePath = z.string().min(1).transform(value => value.split('/').filter(part => part !== '.').join('/').replace(/\/+$/, '')).refine((value) => {
  if (value.startsWith('~') || value.startsWith('/') || value.includes('\\'))
    return false
  return value.split('/').every(part => part !== '..' && part.toLowerCase() !== '.git' && part !== '')
}, 'must be a normalized relative path without ..')
const hook = z.union([
  relativePath,
  z.object({
    script: z.string().refine(value => value.trim().length > 0, 'must not be empty'),
  }).strict(),
])

function emptySection(input: unknown) {
  return input === null
    ? undefined
    : input
}

const hookGroup = z.preprocess(emptySection, z.object({
  before_create: hook.optional(),
  after_create: hook.optional(),
}).strict().optional())

const host = z.object({
  path: z.string().min(1).refine(value => !value.startsWith('~'), 'use an absolute path or a path relative to this checkout'),
  from: z.string().min(1).optional(),
}).strict()

export const configSchema = z.object({
  host: host.optional(),
  worktrees: z.preprocess(emptySection, z.object({
    directory: z.string().min(1).refine(value => !value.startsWith('~'), 'use an absolute path or a path relative to the main checkout').default('../worktrees'),
  }).strict().default({ directory: '../worktrees' })),
  copy: z.preprocess(emptySection, z.array(relativePath).default([])),
  hooks: z.preprocess(emptySection, z.object({
    worktree: hookGroup,
    source: hookGroup,
  }).strict().default({})),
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
  if (typeof input === 'object' && input !== null && 'host' in input && 'worktrees' in input)
    throw new Error('worktrees: cannot be combined with host; the host checkout\'s .wt.yml sets the worktree directory')
  const result = configSchema.safeParse(input ?? {})
  if (!result.success)
    throw new Error(z.prettifyError(result.error))
  return result.data
}
