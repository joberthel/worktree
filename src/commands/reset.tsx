import process from 'node:process'
import { useApp } from 'ink'
import React from 'react'
import { z } from 'zod'
import { resetEnvironment, resolveEnvironmentName } from '../operations/manage.js'
import { ConfirmationPrompt } from '../ui/confirmation-prompt.js'
import { runAndExit } from '../ui/finish-operation.js'
import { ProgressView } from '../ui/progress.js'
import { useConfirmation } from '../ui/use-confirmation.js'
import { useProgress } from '../ui/use-progress.js'

export const args = z.tuple([
  z.string().optional().describe('worktree name'),
])
export const options = z.object({
  force: z.boolean().default(false).describe('skip confirmation'),
})
interface Props { args: [string?], options: z.infer<typeof options> }
export default function Reset({ args: [name], options }: Props) {
  const app = useApp()
  const { confirm, prompt, respond } = useConfirmation()
  const { progress, report } = useProgress()
  React.useEffect(() => {
    void runAndExit(app, async (onProgress) => {
      const target = await resolveEnvironmentName(name, process.cwd())
      return { target, ok: await resetEnvironment(target, process.cwd(), options.force, confirm, undefined, onProgress) }
    }, ({ target, ok }) => ok
      ? `Reset ${target}`
      : { message: 'Reset cancelled', variant: 'info' }, 'Reset failed', report)
  }, [
    app,
    confirm,
    name,
    options.force,
    report,
  ])
  return prompt !== undefined
    ? <ConfirmationPrompt request={prompt} onConfirm={() => respond(true)} onCancel={() => respond(false)} />
    : <ProgressView progress={progress} fallback={`Resetting ${name ?? 'current worktree'}`} />
}
