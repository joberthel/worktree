import type { ConfirmationRequest } from '../operations/confirmation.js'
import process from 'node:process'
import { Box, Text, useInput } from 'ink'
import React from 'react'
import { detailRows } from '../operations/confirmation.js'

type Choice = 'cancel' | 'confirm'

function ChoiceLabel({ selected, color, children }: { selected: boolean, color: string, children: string }) {
  return selected
    ? (
        <Text bold inverse color={color}>
          {` ❯ ${children} `}
        </Text>
      )
    : <Text dimColor>{`   ${children} `}</Text>
}

/**
 * Asks before a destructive operation. Cancel is preselected, so Enter alone
 * never destroys anything; `y` and `n` still answer directly.
 */
export function ConfirmationPrompt({ request, onConfirm, onCancel }: { request: ConfirmationRequest, onConfirm: () => void, onCancel: () => void }) {
  const [choice, setChoice] = React.useState<Choice>('cancel')

  useInput((input, key) => {
    const character = input.toLowerCase()
    if (character === 'y') {
      onConfirm()
    }
    else if (character === 'n' || key.escape) {
      onCancel()
    }
    else if (key.return) {
      (choice === 'confirm'
        ? onConfirm
        : onCancel)()
    }
    else if (key.leftArrow || character === 'h') {
      setChoice('cancel')
    }
    else if (key.rightArrow || character === 'l') {
      setChoice('confirm')
    }
    else if (key.tab) {
      setChoice(current => current === 'cancel'
        ? 'confirm'
        : 'cancel')
    }
  })

  return (
    <Box flexDirection="column">
      <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1} width={Math.min(process.stdout.columns ?? 80, 100)}>
        <Text bold color="yellow">{`⚠ ${request.title}`}</Text>
        <Box flexDirection="column" marginY={1}>
          {detailRows(request.details).map(row => (
            <Box key={row.label} flexDirection="row" gap={2}>
              <Box flexShrink={0}>
                <Text dimColor>{row.label}</Text>
              </Box>
              <Text>{row.value}</Text>
            </Box>
          ))}
        </Box>
        <Text>{request.note}</Text>
      </Box>
      <Box flexDirection="row" gap={1} marginTop={1} paddingX={1}>
        <ChoiceLabel selected={choice === 'cancel'} color="white">Cancel</ChoiceLabel>
        <ChoiceLabel selected={choice === 'confirm'} color="red">{request.action}</ChoiceLabel>
      </Box>
      <Box paddingX={1} marginTop={1}>
        <Text dimColor>←/→ choose · Enter select · y/n answer directly · Esc cancel</Text>
      </Box>
    </Box>
  )
}
