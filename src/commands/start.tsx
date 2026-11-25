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
export default function Start({ args: [name] }: Props) {
  const app = useApp()
  const { progress, report } = useProgress()
  React.useEffect(() => {
    void finishOperation(app, async (onProgress) => {
      const target = await resolveEnvironmentName(name, process.cwd())
      await composeOperation(target, 'start', [], process.cwd(), onProgress)
      return target
    }, target => `Started ${target}`, 'Start failed', report)
  }, [app, name, report])
  return <ProgressView progress={progress} fallback={`Starting ${name ?? 'current worktree'}`} />
}
