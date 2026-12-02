import { Box, Text } from 'ink'
import React from 'react'

/** The frames and timing of the "dots" spinner from cli-spinners. */
const frames = [
  '⠋',
  '⠙',
  '⠹',
  '⠸',
  '⠼',
  '⠴',
  '⠦',
  '⠧',
  '⠇',
  '⠏',
]
const interval = 80

export function Spinner({ label }: { label: string }) {
  const [frame, setFrame] = React.useState(0)
  React.useEffect(() => {
    const timer = setInterval(() => setFrame(previous => (previous + 1) % frames.length), interval)
    return () => clearInterval(timer)
  }, [])
  return (
    <Box gap={1}>
      <Text color="blue">{frames[frame]}</Text>
      <Text>{label}</Text>
    </Box>
  )
}
