import { z } from 'zod'

const relativePath = z.string().min(1).transform(value => value.split('/').filter(part => part !== '.').join('/')).refine((value) => {
  if (value.startsWith('/') || value.includes('\\'))
    return false
  return value.split('/').every(part => part !== '..' && part !== '')
}, 'must be a normalized relative path without ..')
const hook = z.union([
  relativePath,
  z.object({
    script: z.string().refine(value => value.trim().length > 0, 'must not be empty'),
  }).strict(),
])

const hookGroup = z.object({
  before_create: hook.optional(),
  after_create: hook.optional(),
}).strict().optional()

export const configSchema = z.object({
  worktrees: z.object({
    directory: z.string().min(1).default('../worktrees'),
  }).strict().default({ directory: '../worktrees' }),
  copy: z.array(relativePath).default([]),
  hooks: z.object({
    worktree: hookGroup,
    source: hookGroup,
  }).strict().default({}),
}).strict().superRefine((config, ctx) => {
  const paths = [...config.copy].sort()
  for (let index = 1; index < paths.length; index++) {
    if (paths[index] === paths[index - 1] || paths[index].startsWith(`${paths[index - 1]}/`)) {
      ctx.addIssue({
        code: 'custom',
        path: ['copy'],
        message: `overlapping paths: ${paths[index - 1]} and ${paths[index]}`,
      })
    }
  }
})

export type WtConfig = z.infer<typeof configSchema>
export type Hook = z.infer<typeof hook>

export function parseConfig(input: unknown): WtConfig {
  return configSchema.parse(input)
}
