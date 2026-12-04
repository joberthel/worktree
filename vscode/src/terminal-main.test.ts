import process from 'node:process'
import { expect, it, vi } from 'vitest'
import { runInTerminal } from './terminal-process.js'

vi.mock('./terminal-process.js', () => ({
  runInTerminal: vi.fn(),
}))

it('runs the command line that the extension gives the terminal process', async () => {
  await import('./terminal-main.js')
  expect(runInTerminal).toHaveBeenCalledWith(process.argv.slice(2))
})
