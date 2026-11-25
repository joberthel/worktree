import process from 'node:process'
import { useApp } from 'ink'
import React from 'react'
import { z } from 'zod'
import { composeOperation, resolveEnvironmentName } from '../operations/manage.js'
import { finishOperation } from '../ui/finish-operation.js'
import { ProgressView } from '../ui/progress.js'
import { useProgress } from '../ui/use-progress.js'

export const args = z.tuple([
  z.string().optional().describe('worktree name'),
])
interface Props { args: [string?] }
export default function Restart({ args: [name] }: Props) {
  const app = useApp()
  const { progress, report } = useProgress()
  React.useEffect(() => {
    void finishOperation(app, async (onProgress) => {
      const target = await resolveEnvironmentName(name, process.cwd())
      await composeOperation(target, 'restart', [], process.cwd(), onProgress)
      return target
    }, target => `Restarted ${target}`, 'Restart failed', report)
  }, [app, name, report])
  return <ProgressView progress={progress} fallback={`Restarting ${name ?? 'current worktree'}`} />
}
