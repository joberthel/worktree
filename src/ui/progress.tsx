import type { ProgressState } from './progress-state.js'
import { Box, Static, Text } from 'ink'
import React from 'react'
import { HookLogPanel } from './hook-log-panel.js'
import { Spinner } from './spinner.js'

function StepStatus({ failed, children }: { failed: boolean, children: string }) {
  return (
    <Box gap={1}>
      <Box flexShrink={0}>
        <Text color={failed
          ? 'red'
          : 'green'}
        >
          {failed
            ? '✘'
            : '✔'}
        </Text>
      </Box>
      <Text>{children}</Text>
    </Box>
  )
}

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
          <StepStatus key={index} failed={step.status === 'failed'}>
            {step.label.replace(/^Running /, step.status === 'failed'
              ? 'Failed '
              : 'Completed ')}
          </StepStatus>
        )}
      </Static>
      {active !== undefined && <Spinner label={active} />}
      {progress.hook.label && <HookLogPanel hook={progress.hook} />}
    </Box>
  )
}
