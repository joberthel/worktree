import process from 'node:process'
import { Text, useApp } from 'ink'
import React from 'react'
import { listEnvironments } from '../operations/manage.js'
import { finishOperation } from '../ui/finish-operation.js'
import { reportError } from '../ui/report-error.js'

export default function Ls() {
  const app = useApp()
  const [lines, setLines] = React.useState<string[]>(['Loading…'])
  React.useEffect(() => {
    void finishOperation(app, setLines, async () => listEnvironments(process.cwd()), items => items.map(item => `${item.name.padEnd(20)} ${item.branch.padEnd(24)} ${item.dockerStatus.padEnd(10)} ${item.projectName}`), error => [
      `List failed: ${reportError(error)}`,
    ])
  }, [app])
  return <Text>{['NAME                 BRANCH                   DOCKER     PROJECT', ...lines].join('\n')}</Text>
}
