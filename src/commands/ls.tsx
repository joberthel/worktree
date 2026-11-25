import process from 'node:process'
import { useApp } from 'ink'
import React from 'react'
import { listEnvironments } from '../operations/manage.js'
import { runStep } from '../operations/progress.js'
import { formatEnvironmentTable } from '../ui/environment-table.js'
import { finishOperation } from '../ui/finish-operation.js'
import { ProgressView } from '../ui/progress.js'
import { useProgress } from '../ui/use-progress.js'

export default function Ls() {
  const app = useApp()
  const { progress, report } = useProgress()
  React.useEffect(() => {
    void finishOperation(app, async onProgress => runStep(onProgress, 'Loading managed worktrees', async () => listEnvironments(process.cwd())), (items) => {
      if (items.length === 0)
        return { message: 'No managed worktrees. Create one with `wt create <name>`.', variant: 'info' }
      return {
        message: formatEnvironmentTable(items),
        variant: 'plain',
      }
    }, 'List failed', report)
  }, [app, report])
  return <ProgressView progress={progress} fallback="Loading managed worktrees" />
}
