import type { WriteStream } from 'node:tty'
import type { HookLogState } from './progress-state.js'
import { Box, Text, useInput, useStdin, useStdout } from 'ink'
import React from 'react'

export function HookLogPanel({ hook }: { hook: HookLogState }) {
  const { stdout } = useStdout()
  const { isRawModeSupported } = useStdin()
  const visibleLineCount = Math.max(1, Math.min(12, ((stdout as WriteStream).rows ?? 24) - 6))
  const [firstLine, setFirstLine] = React.useState<number>()
  const lines = hook.tail
    ? [
        ...hook.lines,
        { text: hook.tail, stream: hook.tailStream },
      ]
    : hook.lines
  const lastPage = Math.max(0, lines.length - visibleLineCount)
  const start = Math.min(firstLine ?? lastPage, lastPage)
  const visible = lines.slice(start, start + visibleLineCount)
  const canScroll = isRawModeSupported && lastPage > 0

  useInput((_input, key) => {
    if (key.upArrow) {
      setFirstLine(Math.max(0, start - 1))
    }
    else if (key.downArrow) {
      setFirstLine(start + 1 < lastPage
        ? start + 1
        : undefined)
    }
    else if (key.pageUp) {
      setFirstLine(Math.max(0, start - visibleLineCount))
    }
    else if (key.pageDown) {
      setFirstLine(start + visibleLineCount < lastPage
        ? start + visibleLineCount
        : undefined)
    }
    else if (key.home) {
      setFirstLine(0)
    }
    else if (key.end) {
      setFirstLine(undefined)
    }
  }, { isActive: canScroll })

  const startLabel = hook.label.replace(/^Running /, '').replace(/^Completed /, '').replace(/^Failed /, '')
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" width={Math.min((stdout as WriteStream).columns ?? 80, 100)} height={visibleLineCount + 4} paddingX={1} marginBottom={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color="cyan">{startLabel}</Text>
        <Text dimColor>
          {hook.active
            ? 'running'
            : hook.label.startsWith('Failed ')
              ? 'failed'
              : 'finished'}
        </Text>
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
        {canScroll
          ? ' · ↑/↓ or PgUp/PgDn to scroll'
          : ''}
      </Text>
    </Box>
  )
}
