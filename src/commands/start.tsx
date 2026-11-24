import process from 'node:process'
import { Text, useApp } from 'ink'
import React from 'react'
import { z } from 'zod'
import { composeOperation } from '../operations/manage.js'
import { finishOperation } from '../ui/finish-operation.js'

export const args = z.tuple([
  z.string().describe('worktree name'),
])
interface Props { args: [string] }
export default function Start({ args: [name] }: Props) {
  const app = useApp()
  const [message, setMessage] = React.useState('Starting…')
  React.useEffect(() => {
    void finishOperation(app, setMessage, async () => composeOperation(name, 'start', [], process.cwd()), () => `Started ${name}`, 'Start failed')
  }, [app, name])
  return <Text>{message}</Text>
}
