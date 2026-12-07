import type { Repository } from './repositories.js'
import type { TerminalCommand } from './terminals.js'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fake, resetFake, ThemeIcon } from '../test/vscode.js'
import { decodeRequest } from './terminal-request.js'
import { EnvironmentTerminals, isOwnDirectory } from './terminals.js'

const shop: Repository = {
  commonDir: '/code/shop/.git',
  realCommonDir: '/code/shop/.git',
  name: 'shop',
  cwd: '/code/shop',
  folders: ['/code/shop'],
}

function logs(overrides: Partial<TerminalCommand> = {}): TerminalCommand {
  return {
    repository: shop,
    args: [
      'docker',
      'feature/login',
      '--',
      'logs',
      '--follow',
      '--tail',
      '200',
      'app',
    ],
    name: 'Logs: app (feature/login)',
    icon: 'output',
    focus: false,
    shell: false,
    ...overrides,
  }
}

/** What the terminal process of a terminal is asked to run, decoded as it decodes it. */
function request(index: number) {
  const [, argument] = fake.terminals[index].options.shellArgs ?? []
  return decodeRequest(argument)
}

/** The file that the terminal process of a terminal creates when wt has ended. */
function endedFile(index: number) {
  return request(index)?.ended as string
}

/** What the terminal process of a terminal does when wt has ended. */
function wtEnded(index: number) {
  writeFileSync(endedFile(index), '')
}

let executable: string
let terminals: EnvironmentTerminals

beforeEach(() => {
  resetFake()
  executable = '/usr/local/bin/wt'
  terminals = new EnvironmentTerminals(() => executable, '/extension/dist/terminal.js', '/vscode/node')
})

afterEach(() => {
  terminals.dispose()
})

describe('environmentTerminals', () => {
  it('runs wt through the terminal process, without a shell, in the folder of the repository', () => {
    terminals.run(logs())
    const [terminal] = fake.terminals
    expect(terminal.options).toEqual({
      name: 'Logs: app (feature/login)',
      shellPath: '/vscode/node',
      shellArgs: [
        '/extension/dist/terminal.js',
        expect.any(String),
      ],
      cwd: '/code/shop',
      env: { ELECTRON_RUN_AS_NODE: '1' },
      iconPath: new ThemeIcon('output'),
      isTransient: true,
    })
    expect(request(0)).toEqual({
      command: [
        '/usr/local/bin/wt',
        'docker',
        'feature/login',
        '--',
        'logs',
        '--follow',
        '--tail',
        '200',
        'app',
      ],
      ended: expect.any(String),
      closeOnSuccess: false,
    })
    expect(existsSync(dirname(endedFile(0)))).toBe(true)
    expect(existsSync(endedFile(0))).toBe(false)
    expect(terminal.preservedFocus).toEqual([true])
  })

  it('runs another program in another folder, such as docker in the main worktree, in a terminal of its own', () => {
    terminals.run(logs())
    const compose = logs({
      program: 'docker',
      cwd: '/code/shop-main',
      args: ['compose', 'up', '-d'],
      name: 'Compose: up -d (shop-main)',
    })
    terminals.run(compose)
    expect(fake.terminals[1].options.cwd).toBe('/code/shop-main')
    expect(request(1)?.command).toEqual(['docker', 'compose', 'up', '-d'])
    terminals.run(compose)
    expect(fake.terminals).toHaveLength(2)
    terminals.run({ ...compose, cwd: '/code/shop' })
    expect(fake.terminals).toHaveLength(3)
  })

  it('gives VS Code no variable to replace in the arguments, and the terminal process gets the arguments as they were', () => {
    const args = [
      'docker',
      'feature/login',
      '--',
      'exec',
      'app',
      'sh',
      '-c',
      `for file in *.log; do wc -l "\${file}"; done \${env:HOME} \${workspaceFolder}`,
    ]
    executable = `/opt/\${userHome}/wt`
    terminals.run(logs({ args, name: 'Compose: exec app sh -c (feature/login)' }))
    expect(fake.terminals[0].options.shellArgs?.join(' ')).not.toContain('$')
    expect(request(0)?.command).toEqual([executable, ...args])
  })

  it('takes the focus for a command that reads input', () => {
    terminals.run(logs({
      args: [
        'docker',
        'feature/login',
        '--',
        'exec',
        'app',
        'bin/console',
      ],
      focus: true,
    }))
    expect(fake.terminals[0].preservedFocus).toEqual([false])
  })

  it('shows the terminal of a command again while wt runs in it', () => {
    terminals.run(logs())
    terminals.run(logs({ focus: true }))
    expect(fake.terminals).toHaveLength(1)
    expect(fake.terminals[0].preservedFocus).toEqual([true, false])
  })

  it('runs a command again in a new terminal once wt has ended in its terminal, and closes the old one', async () => {
    terminals.run(logs())
    const ended = endedFile(0)
    wtEnded(0)
    terminals.run(logs())
    expect(fake.terminals).toHaveLength(2)
    expect(fake.terminals[0].disposed).toBe(true)
    expect(existsSync(ended)).toBe(false)
    expect(endedFile(1)).not.toBe(ended)
    // The close of the old terminal arrives later and leaves the new one alone.
    await Promise.resolve()
    terminals.run(logs())
    expect(fake.terminals).toHaveLength(2)
    expect(fake.terminals[1].shown).toBe(2)
  })

  it('runs a command again when the process of its terminal has exited before VS Code reported it', () => {
    terminals.run(logs())
    fake.terminals[0].exitStatus = { code: 0 }
    terminals.run(logs())
    expect(fake.terminals).toHaveLength(2)
  })

  it('forgets a terminal that was closed, and removes its file', async () => {
    terminals.run(logs())
    const ended = endedFile(0)
    wtEnded(0)
    fake.terminals[0].exit(0)
    await Promise.resolve()
    expect(existsSync(ended)).toBe(false)
    terminals.run(logs())
    expect(fake.terminals).toHaveLength(2)
    expect(fake.terminals[1].shown).toBe(1)
  })

  it('opens a new terminal for each shell, which closes when the shell exits with 0', () => {
    const shell = logs({
      args: [
        'docker',
        'feature/login',
        '--',
        'exec',
        'app',
        'sh',
      ],
      name: 'Shell: app (feature/login)',
      icon: 'terminal',
      focus: true,
      shell: true,
    })
    terminals.run(shell)
    terminals.run(shell)
    expect(fake.terminals).toHaveLength(2)
    expect(fake.terminals.map(({ preservedFocus }) => preservedFocus)).toEqual([
      [false],
      [false],
    ])
    expect(request(1)).toEqual({
      command: [
        '/usr/local/bin/wt',
        'docker',
        'feature/login',
        '--',
        'exec',
        'app',
        'sh',
      ],
      closeOnSuccess: true,
    })
  })

  it('keeps one terminal per command and repository, and reads the executable for each command', () => {
    terminals.run(logs())
    terminals.run(logs({
      args: [
        'docker',
        'feature/login',
        '--',
        'logs',
        '--follow',
        '--tail',
        '200',
      ],
    }))
    executable = 'wt'
    terminals.run(logs({
      repository: { ...shop, commonDir: '/code/api/.git', cwd: '/code/api' },
    }))
    expect(fake.terminals).toHaveLength(3)
    expect(fake.terminals[2].options).toMatchObject({ cwd: '/code/api' })
    expect(request(2)?.command[0]).toBe('wt')
    expect(new Set(fake.terminals.map((_terminal, index) => endedFile(index))).size).toBe(3)
  })

  it('makes a new directory for the files when the system has removed the old one', () => {
    terminals.run(logs())
    const old = dirname(endedFile(0))
    rmSync(old, { recursive: true })
    terminals.run(logs({
      args: ['docker', 'feature/login', '--', 'ps'],
    }))
    expect(dirname(endedFile(1))).not.toBe(old)
    expect(existsSync(dirname(endedFile(1)))).toBe(true)
    expect(existsSync(old)).toBe(false)
  })

  it('makes a new directory for the files when the old path is no longer its own directory', () => {
    terminals.run(logs())
    const old = dirname(endedFile(0))
    rmSync(old, { recursive: true })
    const target = mkdtempSync(join(tmpdir(), 'wt-vscode-test-'))
    symlinkSync(target, old)
    try {
      terminals.run(logs({
        args: ['docker', 'feature/login', '--', 'ps'],
      }))
      expect(dirname(endedFile(1))).not.toBe(old)
    }
    finally {
      rmSync(old, { force: true })
      rmSync(target, { recursive: true, force: true })
    }
  })

  it('runs with the Node.js of the extension host by default', () => {
    const own = new EnvironmentTerminals(() => 'wt', '/extension/dist/terminal.js')
    own.run(logs())
    expect(fake.terminals[0].options.shellPath).toBe(process.execPath)
    own.dispose()
  })

  it('leaves the terminals open when it is disposed, and removes the files and its directory', async () => {
    terminals.run(logs())
    const directory = dirname(endedFile(0))
    terminals.dispose()
    expect(fake.terminals[0].disposed).toBe(false)
    expect(existsSync(directory)).toBe(false)
    fake.terminals[0].exit(0)
    await Promise.resolve()
    terminals.dispose()
  })

  it('creates no directory before the first terminal', () => {
    const unused = new EnvironmentTerminals(() => 'wt', '/extension/dist/terminal.js')
    expect(() => unused.dispose()).not.toThrow()
  })
})

describe('isOwnDirectory', () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'wt-vscode-test-'))
  })

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it('accepts a directory of this user', () => {
    expect(isOwnDirectory(directory)).toBe(true)
  })

  it('rejects a directory of another user', () => {
    expect(isOwnDirectory(directory, (process.getuid?.() ?? 0) + 1)).toBe(false)
  })

  it('accepts any directory where the system has no user IDs', () => {
    expect(isOwnDirectory(directory, undefined)).toBe(true)
  })

  it('rejects a link to a directory, a file and a missing path', () => {
    mkdirSync(join(directory, 'real'))
    symlinkSync(join(directory, 'real'), join(directory, 'link'))
    writeFileSync(join(directory, 'file'), '')
    expect(isOwnDirectory(join(directory, 'link'))).toBe(false)
    expect(isOwnDirectory(join(directory, 'file'))).toBe(false)
    expect(isOwnDirectory(join(directory, 'missing'))).toBe(false)
  })
})
