import process from 'node:process'
import { useApp } from 'ink'
import React from 'react'
import { z } from 'zod'
import { createEnvironment } from '../operations/create.js'
import { runAndExit } from '../ui/finish-operation.js'
import { ProgressView } from '../ui/progress.js'
import { useProgress } from '../ui/use-progress.js'

export const args = z.tuple([
  z.string().describe('worktree name'),
])
export const options = z.object({
  branch: z.string().optional().describe('use an existing local or remote branch'),
  from: z.string().optional().describe('create branch from a ref'),
})
interface Props { args: [string], options: z.infer<typeof options> }
export default function Create({ args: [name], options }: Props) {
  const app = useApp()
  const { progress, report } = useProgress()
  React.useEffect(() => {
    void runAndExit(app, async onProgress => createEnvironment(name, options, process.cwd(), onProgress), result => `Created ${name} at ${result.path} (${result.projectName})`, 'Create failed', report)
  }, [app, name, options, report])
  return <ProgressView progress={progress} fallback={`Preparing ${name}`} />
}
