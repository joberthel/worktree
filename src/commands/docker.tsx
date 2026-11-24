import process from 'node:process'
import { Text, useApp } from 'ink'
import React from 'react'
import { z } from 'zod'
import { composeOperation } from '../operations/manage.js'
import { finishOperation } from '../ui/finish-operation.js'

export const args = z.tuple([
  z.string().describe('worktree name'),
]).rest(z.string())
interface Props { args: [string, ...string[]] }
export default function Docker({ args: [name, ...composeArgs] }: Props) {
  const app = useApp()
  const [message, setMessage] = React.useState('')
  React.useEffect(() => {
    void finishOperation(app, setMessage, async () => composeOperation(name, 'docker', composeArgs, process.cwd()), () => '', 'Docker Compose failed')
  }, [app, name, composeArgs])
  return <Text>{message}</Text>
}
