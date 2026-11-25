#!/usr/bin/env node
import process from 'node:process'
import Pastel from 'pastel'
import { composeOperation, resolveEnvironmentName } from './operations/manage.js'
import { formatStatus } from './ui/format-status.js'

const app = new Pastel({ name: 'wt', version: '0.0.1', importMeta: import.meta })
const args = process.argv.slice(2)
if (args[0] === 'docker') {
  const separator = args.indexOf('--')
  if ((separator !== 1 && separator !== 2) || args[1] === '') {
    process.stderr.write('Usage: wt docker [worktree name] -- <compose arguments...>\n')
    process.exitCode = 2
  }
  else {
    try {
      const name = await resolveEnvironmentName(separator === 2
        ? args[1]
        : undefined, process.cwd())
      await composeOperation(name, 'docker', args.slice(separator + 1), process.cwd())
    }
    catch (error) {
      process.stderr.write(`${formatStatus(`wt docker failed: ${error instanceof Error
        ? error.message
        : String(error)}`, 'error')}\n`)
      process.exitCode = 1
    }
  }
}
else {
  await app.run()
}
