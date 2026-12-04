import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { decodeRequest, encodeRequest } from './terminal-request.js'

/** A Compose command with words that VS Code would replace in the arguments of a terminal. */
const command = [
  '/usr/local/bin/wt',
  'docker',
  'feature/login',
  '--',
  'exec',
  'app',
  'sh',
  '-c',
  `for file in *.log; do wc -l "\${file}" "\${env:HOME}" \${workspaceFolder}; done`,
]

function encoded(value: unknown) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64')
}

describe('terminal request', () => {
  it('passes a command on exactly, in an argument without a $ that VS Code could take for a variable', () => {
    const argument = encodeRequest({ command, ended: '/tmp/wt-vscode-1/ended', closeOnSuccess: false })
    expect(argument).toMatch(/^[\w+/=]+$/)
    expect(decodeRequest(argument)).toEqual({ command, ended: '/tmp/wt-vscode-1/ended', closeOnSuccess: false })
    expect(decodeRequest(encodeRequest({
      command: ['wt', 'docker', 'ünïcode', '--', 'ps'],
    }))).toEqual({
      command: ['wt', 'docker', 'ünïcode', '--', 'ps'],
    })
  })

  it.each([
    ['no argument', undefined],
    ['an argument that is no JSON', 'not base64 JSON'],
    [
      'no command',
      encoded({ ended: '/tmp/ended' }),
    ],
    [
      'an empty command',
      encoded({ command: [] }),
    ],
    [
      'a command with a number',
      encoded({
        command: ['wt', 1],
      }),
    ],
    [
      'an ended file that is no string',
      encoded({
        command: ['wt'],
        ended: 1,
      }),
    ],
    [
      'a closeOnSuccess that is no boolean',
      encoded({
        command: ['wt'],
        closeOnSuccess: 'yes',
      }),
    ],
    [
      'null',
      encoded(null),
    ],
  ])('finds no request in %s', (_case, argument) => {
    expect(decodeRequest(argument)).toBeUndefined()
  })
})
