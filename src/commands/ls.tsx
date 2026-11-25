import process from 'node:process'
import { useApp } from 'ink'
import React from 'react'
import { listEnvironments } from '../operations/manage.js'
import { runStep } from '../operations/progress.js'
import { finishOperation } from '../ui/finish-operation.js'
import { formatStatus } from '../ui/format-status.js'
import { ProgressView } from '../ui/progress.js'
import { useProgress } from '../ui/use-progress.js'

export default function Ls() {
  const app = useApp()
  const { progress, report } = useProgress()
  React.useEffect(() => {
    void finishOperation(app, async onProgress => runStep(onProgress, 'Loading managed worktrees', async () => listEnvironments(process.cwd())), (items) => {
      if (items.length === 0)
        return { message: 'No managed worktrees. Create one with `wt create <name>`.', variant: 'info' }
      const nameWidth = Math.max(4, ...items.map(item => item.name.length))
      const branchWidth = Math.max(6, ...items.map(item => item.branch.length))
      const rows = items.map((item) => {
        const icon = item.dockerStatus === 'running'
          ? '●'
          : item.dockerStatus === 'stopped'
            ? '○'
            : '!'
        const status = formatStatus(`${icon} ${item.dockerStatus}`, item.dockerStatus === 'running'
          ? 'success'
          : item.dockerStatus === 'stopped'
            ? 'warning'
            : 'error')
        return `${item.name.padEnd(nameWidth)}  ${item.branch.padEnd(branchWidth)}  ${status}  ${item.projectName}`
      })
      return {
        message: [`${'NAME'.padEnd(nameWidth)}  ${'BRANCH'.padEnd(branchWidth)}  STATE    PROJECT`, ...rows].join('\n'),
        variant: 'plain',
      }
    }, 'List failed', report)
  }, [app, report])
  return <ProgressView progress={progress} fallback="Loading managed worktrees" />
}
