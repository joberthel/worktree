import process from 'node:process'
import { Text, useApp } from 'ink'
import React from 'react'
import { z } from 'zod'
import { inspectEnvironment } from '../operations/manage.js'
import { finishOperation } from '../ui/finish-operation.js'

export const args = z.tuple([
  z.string().describe('worktree name'),
])
interface Props { args: [string] }
export default function Info({ args: [name] }: Props) {
  const app = useApp()
  const [message, setMessage] = React.useState('Loading…')
  React.useEffect(() => {
    void finishOperation(app, setMessage, async () => inspectEnvironment(name, process.cwd()), state => JSON.stringify(state, null, 2), 'Info failed')
  }, [app, name])
  return <Text>{message}</Text>
}
