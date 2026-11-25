import process from 'node:process'
import { useApp } from 'ink'
import React from 'react'
import { z } from 'zod'
import { composeOperation } from '../operations/manage.js'
import { finishOperation } from '../ui/finish-operation.js'
import { ProgressView } from '../ui/progress.js'
import { useProgress } from '../ui/use-progress.js'

export const args = z.tuple([
  z.string().describe('worktree name'),
]).rest(z.string())
interface Props { args: [string, ...string[]] }
export default function Docker({ args: [name, ...composeArgs] }: Props) {
  const app = useApp()
  const { progress, report } = useProgress()
  React.useEffect(() => {
    void finishOperation(app, async onProgress => composeOperation(name, 'docker', composeArgs, process.cwd(), onProgress), () => 'Docker Compose command completed', 'Docker Compose failed', report)
  }, [app, name, composeArgs, report])
  return <ProgressView progress={progress} fallback={`Running docker compose ${composeArgs.join(' ')}`} />
}
