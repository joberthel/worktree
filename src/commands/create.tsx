import process from 'node:process'
import { useApp } from 'ink'
import React from 'react'
import { z } from 'zod'
import { createEnvironment } from '../operations/create.js'
import { reportError } from '../ui/report-error.js'

export const args = z.tuple([
  z.string().describe('worktree name'),
])
export const options = z.object({
  branch: z.string().optional().describe('use an existing local branch'),
  from: z.string().optional().describe('create branch from a ref'),
})
interface Props { args: [string], options: z.infer<typeof options> }
export default function Create({ args: [name], options }: Props) {
  const app = useApp()
  React.useEffect(() => {
    app.exit()
    void createEnvironment(name, options, process.cwd())
      .then(result => process.stdout.write(`Created ${name} at ${result.path} (${result.projectName})\n`))
      .catch((error) => {
        process.stderr.write(`Create failed: ${reportError(error)}\n`)
      })
  }, [app, name, options])
  return null
}
