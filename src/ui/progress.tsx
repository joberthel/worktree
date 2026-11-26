import type { ProgressState } from './progress-state.js'
import { Spinner, StatusMessage } from '@inkjs/ui'
import { Box, Static } from 'ink'
import React from 'react'
import { HookLogPanel } from './hook-log-panel.js'

export function ProgressView({ progress, fallback, finished = false }: { progress: ProgressState, fallback: string, finished?: boolean }) {
  const active = finished
    ? undefined
    : progress.current ?? (progress.steps.length === 0
      ? fallback
      : undefined)
  return (
    <Box flexDirection="column">
      <Static items={progress.steps}>
        {(step, index) => (
          <StatusMessage
            key={index}
            variant={step.status === 'failed'
              ? 'error'
              : 'success'}
          >
            {step.label.replace(/^Running /, step.status === 'failed'
              ? 'Failed '
              : 'Completed ')}
          </StatusMessage>
        )}
      </Static>
      {active !== undefined && <Spinner label={active} />}
      {progress.hook.label && <HookLogPanel hook={progress.hook} />}
    </Box>
  )
}
