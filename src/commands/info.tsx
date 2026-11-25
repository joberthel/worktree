import process from 'node:process'
import { useApp } from 'ink'
import React from 'react'
import { z } from 'zod'
import { inspectEnvironment, resolveEnvironmentName } from '../operations/manage.js'
import { runStep } from '../operations/progress.js'
import { finishOperation } from '../ui/finish-operation.js'
import { ProgressView } from '../ui/progress.js'
import { useProgress } from '../ui/use-progress.js'

export const args = z.tuple([
  z.string().optional().describe('worktree name'),
])
interface Props { args: [string?] }
export default function Info({ args: [name] }: Props) {
  const app = useApp()
  const { progress, report } = useProgress()
  React.useEffect(() => {
    void finishOperation(app, async onProgress => runStep(onProgress, `Loading ${name ?? 'current worktree'}`, async () => inspectEnvironment(await resolveEnvironmentName(name, process.cwd()), process.cwd())), state => ({
      message: [
        `Worktree: ${state.name}`,
        `Branch:   ${state.branch}`,
        `Status:   ${state.status}`,
        `Path:     ${state.path}`,
        `Compose:  ${state.projectName}`,
        `Containers: ${state.containers.length ? '' : 'none'}`,
        ...state.containers.map(container => `  ${container}`),
        `Volumes: ${Object.keys(state.volumes).length
          ? ''
          : 'none'}`,
        ...Object.entries(state.volumes).map(([logical, volume]) => `  ${logical} → ${volume}`),
      ].join('\n'),
      variant: 'plain',
    }), 'Info failed', report)
  }, [app, name, report])
  return <ProgressView progress={progress} fallback={`Loading ${name ?? 'current worktree'}`} />
}
