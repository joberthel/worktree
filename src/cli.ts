#!/usr/bin/env node
import process from 'node:process'
import Pastel from 'pastel'
import { composeOperation } from './operations/manage.js'

const app = new Pastel({ name: 'wt', version: '0.0.1', importMeta: import.meta })
const args = process.argv.slice(2)
if (args[0] === 'docker') {
  const separator = args.indexOf('--')
  if (separator !== 2 || args[1] === undefined || args[1] === '') {
    process.stderr.write('Usage: wt docker <worktree name> -- <compose arguments...>\n')
    process.exitCode = 2
  }
  else {
    try {
      await composeOperation(args[1], 'docker', args.slice(separator + 1), process.cwd())
    }
    catch (error) {
      process.stderr.write(`wt docker failed: ${error instanceof Error
        ? error.message
        : String(error)}\n`)
      process.exitCode = 1
    }
  }
}
else {
  await app.run()
}
