import { describe, expect, it } from 'vitest'
import { helpJson, usage } from './help.js'

describe('usage', () => {
  it('names the commands without JSON output', () => {
    expect(usage()).toContain('\n  --format <text|json>     Output format, for all commands except cd, docker, completion, and shell-init\n')
  })

  it('offers the working directory to every command except those that print a shell script', () => {
    expect(usage('shell-init')).toBe('Usage: wt shell-init <zsh|bash>\n\nPrint the shell function for wt cd')
    expect(usage('cd')).toBe('Usage: wt cd [name]\n\nChange to the worktree directory (needs wt shell-init)\n\nOptions:\n  -w, --working-dir <dir>  Run as if wt was started in <dir>')
  })
})

describe('helpJson', () => {
  it('names the commands without JSON output', () => {
    expect(helpJson().options).toContainEqual(expect.objectContaining({
      name: '--format',
      description: 'Output format, for all commands except cd, docker, completion, and shell-init (default: text, or WT_FORMAT)',
    }))
  })

  it('lists JSON only for path, not for cd', () => {
    expect(helpJson('path')).toMatchObject({
      usage: 'wt path [name]',
      formats: ['text', 'json'],
    })
    expect(helpJson('cd')).toMatchObject({
      usage: 'wt cd [name]',
      formats: ['text'],
    })
  })
})
