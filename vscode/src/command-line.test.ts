import { describe, expect, it } from 'vitest'
import { splitCommandLine } from './command-line.js'

describe('splitCommandLine', () => {
  it.each([
    [
      'ps',
      ['ps'],
    ],
    [
      '  logs   -f\tapp  ',
      ['logs', '-f', 'app'],
    ],
    ['', []],
    ['   ', []],
    [
      'exec app sh -c "echo hi; ls"',
      [
        'exec',
        'app',
        'sh',
        '-c',
        'echo hi; ls',
      ],
    ],
    [
      'exec app sh -c \'echo "$HOME"\'',
      [
        'exec',
        'app',
        'sh',
        '-c',
        'echo "$HOME"',
      ],
    ],
    [
      'run --rm -e GREETING="hello world" app',
      [
        'run',
        '--rm',
        '-e',
        'GREETING=hello world',
        'app',
      ],
    ],
    [
      'exec app echo "a \\"quoted\\" \\\\ \\$HOME \\`x\\` \\n"',
      [
        'exec',
        'app',
        'echo',
        'a "quoted" \\ $HOME `x` \\n',
      ],
    ],
    [
      'exec app ls my\\ dir \\\'',
      ['exec', 'app', 'ls', 'my dir', '\''],
    ],
    [
      'exec app echo \'\' ""',
      ['exec', 'app', 'echo', '', ''],
    ],
    [
      'exec app echo "a"\'b\'c',
      ['exec', 'app', 'echo', 'abc'],
    ],
    [
      'exec app echo trailing\\',
      ['exec', 'app', 'echo', 'trailing\\'],
    ],
  ])('splits %j', (line, args) => {
    expect(splitCommandLine(line)).toEqual({ args })
  })

  it('passes on what a shell would expand', () => {
    expect(splitCommandLine('exec app echo $HOME ~ * | grep x; rm -rf / && `id` $(id) > out')).toEqual({
      args: [
        'exec',
        'app',
        'echo',
        '$HOME',
        '~',
        '*',
        '|',
        'grep',
        'x;',
        'rm',
        '-rf',
        '/',
        '&&',
        '`id`',
        '$(id)',
        '>',
        'out',
      ],
    })
  })

  it('asks to close a quote', () => {
    expect(splitCommandLine('exec app sh -c "echo hi')).toEqual({ error: 'Close the double quote.' })
    expect(splitCommandLine('exec app sh -c \'echo hi')).toEqual({ error: 'Close the single quote.' })
    expect(splitCommandLine('exec app echo "trailing\\"')).toEqual({ error: 'Close the double quote.' })
  })
})
