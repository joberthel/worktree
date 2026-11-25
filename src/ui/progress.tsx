import type { ProgressState } from './use-progress.js'
import process from 'node:process'
import { ConfirmInput, Spinner, StatusMessage } from '@inkjs/ui'
import { Box, Text } from 'ink'
import React from 'react'
import { HookLogPanel } from './hook-log-panel.js'

export function ProgressView({ progress, fallback }: { progress: ProgressState, fallback: string }) {
  const isRunning = progress.current !== undefined && progress.current.length > 0
  return (
    <Box flexDirection="column">
      {progress.steps.map(step => (
        <StatusMessage
          key={`${step.label}-${step.status}`}
          variant={step.status === 'failed'
            ? 'error'
            : 'success'}
        >
          {step.status === 'completed'
            ? step.label.replace(/^Running /, 'Completed ')
            : step.status === 'failed'
              ? step.label.replace(/^Running /, 'Failed ')
              : step.label}
        </StatusMessage>
      ))}
      {isRunning
        ? process.stdout.isTTY
          ? <Spinner label={progress.current} />
          : (
              <Text color="cyan">
                ●
                {progress.current}
              </Text>
            )
        : progress.steps.length === 0
          ? process.stdout.isTTY
            ? <Spinner label={fallback} />
            : (
                <Text color="cyan">
                  ●
                  {fallback}
                </Text>
              )
          : null}
      {progress.hook.label.length > 0 && <HookLogPanel hook={progress.hook} />}
    </Box>
  )
}

export function ConfirmationPrompt({ summary, onConfirm, onCancel }: { summary: string, onConfirm: () => void, onCancel: () => void }) {
  return (
    <Box flexDirection="column" gap={1}>
      <StatusMessage variant="warning">{summary}</StatusMessage>
      <ConfirmInput defaultChoice="cancel" onConfirm={onConfirm} onCancel={onCancel} />
    </Box>
  )
}
