import process from 'node:process'
import { Text, useApp } from 'ink'
import React from 'react'
import { z } from 'zod'
import { removeEnvironment } from '../operations/manage.js'
import { runAndExit } from '../ui/finish-operation.js'
import { useConfirmation } from '../ui/use-confirmation.js'

export const args = z.tuple([
  z.string().describe('worktree name'),
])
export const options = z.object({
  force: z.boolean().default(false).describe('skip confirmation'),
})
interface Props { args: [string], options: z.infer<typeof options> }
export default function Rm({ args: [name], options }: Props) {
  const app = useApp()
  const { confirm, prompt } = useConfirmation()
  React.useEffect(() => {
    void runAndExit(app, async () => removeEnvironment(name, process.cwd(), options.force, confirm, async () => {
      await app.waitUntilRenderFlush()
      app.exit()
    }), ok => ok
      ? `Removed ${name}`
      : 'Removal cancelled', 'Remove failed')
  }, [app, confirm, name, options.force])
  return <Text>{prompt ?? 'Removing…'}</Text>
}
