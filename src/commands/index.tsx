import { Box, Text } from 'ink'
import React from 'react'

export default function Index() {
  return (
    <Box flexDirection="column" gap={1}>
      <Text bold color="cyan">wt</Text>
      <Text>Isolated Git worktrees with their own Docker Compose environments.</Text>
      <Text dimColor>Start here: wt create feature/my-change</Text>
      <Text dimColor>Run wt --help to see all commands.</Text>
    </Box>
  )
}
