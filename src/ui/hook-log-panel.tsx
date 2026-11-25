import type { HookLogState } from './use-progress.js'
import process from 'node:process'
import { Box, Text, useInput } from 'ink'
import React from 'react'

const visibleLineCount = 12

export function HookLogPanel({ hook }: { hook: HookLogState }) {
  const [scrollFromBottom, setScrollFromBottom] = React.useState(0)
  const lines = hook.tail
    ? [
        ...hook.lines,
        { text: hook.tail, stream: hook.tailStream },
      ]
    : hook.lines
  const maxScroll = Math.max(0, lines.length - visibleLineCount)
  const start = Math.max(0, lines.length - visibleLineCount - scrollFromBottom)
  const visible = lines.slice(start, start + visibleLineCount)

  useInput((_input, key) => {
    if (key.upArrow)
      setScrollFromBottom(current => Math.min(maxScroll, current + 1))
    else if (key.downArrow)
      setScrollFromBottom(current => Math.max(0, current - 1))
    else if (key.pageUp)
      setScrollFromBottom(current => Math.min(maxScroll, current + visibleLineCount))
    else if (key.pageDown)
      setScrollFromBottom(current => Math.max(0, current - visibleLineCount))
    else if (key.home)
      setScrollFromBottom(maxScroll)
    else if (key.end)
      setScrollFromBottom(0)
  }, { isActive: process.stdout.isTTY === true && lines.length > visibleLineCount })

  const startLabel = hook.label.replace(/^Running /, '').replace(/^Completed /, '').replace(/^Failed /, '')
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" width={Math.min(process.stdout.columns ?? 80, 100)} height={16} paddingX={1} marginBottom={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color="cyan">{startLabel}</Text>
        <Text dimColor>{hook.active ? 'running' : 'finished'}</Text>
      </Box>
      <Box flexDirection="column" height={visibleLineCount} overflowY="hidden">
        {visible.length > 0
          ? visible.map((line, index) => (
              <Text
                key={`${start + index}-${line.stream}`}
                color={line.stream === 'stderr'
                  ? 'red'
                  : undefined}
                wrap="truncate-end"
              >
                {line.text || ' '}
              </Text>
            ))
          : <Text dimColor>{hook.active ? 'Waiting for hook output…' : 'Hook finished without output.'}</Text>}
      </Box>
      <Text dimColor>
        {lines.length > 0
          ? `Lines ${start + 1}–${Math.min(start + visibleLineCount, lines.length)} of ${lines.length}`
          : 'No output yet'}
        {lines.length > visibleLineCount
          ? ' · ↑/↓ or PgUp/PgDn to scroll'
          : ''}
      </Text>
    </Box>
  )
}
