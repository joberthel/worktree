/*
 * The entry point of dist/terminal.js, the process of the terminals that the
 * Worktrees view opens. See terminal-process.ts.
 */

import process from 'node:process'
import { runInTerminal } from './terminal-process.js'

runInTerminal(process.argv.slice(2))
