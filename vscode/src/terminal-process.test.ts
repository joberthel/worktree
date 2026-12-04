import type { TerminalHost } from './terminal-process.js'
import type { TerminalRequest } from './terminal-request.js'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { discardDelay, discardInput, nodeHost, runInTerminal, waitForKey } from './terminal-process.js'
import { encodeRequest } from './terminal-request.js'

/** The lines the terminal process writes, without the marks before them. */
function lines(write: TerminalHost['write'] & { mock: { calls: string[][] } }) {
  return write.mock.calls.map(([text]) => text.replaceAll('\u001B[0m\u001B[7m * \u001B[0m ', '* '))
}

const ps: TerminalRequest = {
  command: [
    '/usr/local/bin/wt',
    'docker',
    'feature/login',
    '--',
    'ps',
  ],
  ended: '/tmp/wt-vscode-1/ended',
  closeOnSuccess: false,
}

function setup(request: TerminalRequest | string = ps) {
  const child = new EventEmitter()
  let pressKey = () => {}
  const host = {
    spawn: vi.fn((_file: string, _args: readonly string[]) => child),
    ignoreInterrupts: vi.fn(),
    write: vi.fn((_text: string) => {}),
    touch: vi.fn((_path: string) => {}),
    discardInput: vi.fn(async () => {}),
    waitForKey: vi.fn(async () => new Promise<void>((resolve) => {
      pressKey = resolve
    })),
    exit: vi.fn((_code: number) => {}),
  }
  runInTerminal([
    typeof request === 'string'
      ? request
      : encodeRequest(request),
  ], host as unknown as TerminalHost)
  return {
    child,
    host,
    pressKey: () => pressKey(),
  }
}

describe('runInTerminal', () => {
  it('runs the command of the request, after it stopped ending on Ctrl+C', () => {
    const { host } = setup()
    expect(host.spawn).toHaveBeenCalledWith('/usr/local/bin/wt', ['docker', 'feature/login', '--', 'ps'])
    expect(host.ignoreInterrupts.mock.invocationCallOrder[0]).toBeLessThan(host.spawn.mock.invocationCallOrder[0])
    expect(host.write).not.toHaveBeenCalled()
    expect(host.waitForKey).not.toHaveBeenCalled()
  })

  it('tells the extension that wt has ended, says so, drops the keys typed meanwhile, and exits when a key is pressed', async () => {
    const { child, host, pressKey } = setup()
    child.emit('exit', 0, null)
    expect(host.touch).toHaveBeenCalledWith('/tmp/wt-vscode-1/ended')
    await vi.waitFor(() => expect(host.waitForKey).toHaveBeenCalledTimes(1))
    expect(lines(host.write)).toEqual(['\r\n* wt exited.', '\r\n* Press any key to close the terminal.'])
    expect(host.discardInput.mock.invocationCallOrder[0]).toBeLessThan(host.write.mock.invocationCallOrder[1])
    expect(host.exit).not.toHaveBeenCalled()
    pressKey()
    await vi.waitFor(() => expect(host.exit).toHaveBeenCalledWith(0))
  })

  it.each([
    [1, null, 'wt exited with code 1.'],
    [130, null, 'wt exited with code 130.'],
    [null, 'SIGTERM', 'wt was ended by SIGTERM.'],
  ])('says how wt ended with code %s and signal %s', (code, signal, message) => {
    const { child, host } = setup()
    child.emit('exit', code, signal)
    expect(lines(host.write)[0]).toBe(`\r\n* ${message}`)
  })

  it.each([
    ['ENOENT', 'Could not run /usr/local/bin/wt. Install wt or set the wt.path setting.'],
    ['EACCES', 'Could not run /usr/local/bin/wt. Install wt or set the wt.path setting.'],
    ['EMFILE', 'Could not run /usr/local/bin/wt: spawn EMFILE'],
  ])('says why wt could not be started with %s, once', (code, message) => {
    const { child, host } = setup()
    child.emit('error', Object.assign(new Error(`spawn ${code}`), { code }))
    child.emit('exit', -2, null)
    expect(lines(host.write)).toEqual([`\r\n* ${message}`])
    expect(host.touch).toHaveBeenCalledTimes(1)
  })

  it('closes the terminal of a shell at once when it exits with 0, and keeps it open otherwise', async () => {
    const shell = {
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
    }
    const exited = setup(shell)
    exited.child.emit('exit', 0, null)
    expect(exited.host.exit).toHaveBeenCalledWith(0)
    expect(exited.host.write).not.toHaveBeenCalled()
    expect(exited.host.touch).not.toHaveBeenCalled()
    const failed = setup(shell)
    failed.child.emit('exit', 127, null)
    await vi.waitFor(() => expect(failed.host.waitForKey).toHaveBeenCalledTimes(1))
    expect(lines(failed.host.write)[0]).toBe('\r\n* wt exited with code 127.')
    expect(failed.host.exit).not.toHaveBeenCalled()
  })

  it('says so when it got no request it can read, and runs nothing', async () => {
    const { host, pressKey } = setup(`\${file}`)
    expect(host.spawn).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(host.waitForKey).toHaveBeenCalledTimes(1))
    expect(lines(host.write)[0]).toBe('\r\n* The terminal got no command to run. Report this as a bug of the wt extension.')
    pressKey()
    await vi.waitFor(() => expect(host.exit).toHaveBeenCalledWith(0))
  })
})

describe('nodeHost', () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'wt-vscode-test-'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(directory, { recursive: true, force: true })
  })

  it('runs a program without the variable that makes VS Code run as Node.js', async () => {
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1')
    const child = nodeHost.spawn(process.execPath, ['-e', 'process.exit(process.env.ELECTRON_RUN_AS_NODE === undefined ? 3 : 4)'])
    const code = await new Promise(resolve => child.once('exit', resolve))
    expect(code).toBe(3)
  })

  it('keeps running on Ctrl+C and Ctrl+\\', () => {
    const before = {
      SIGINT: process.listeners('SIGINT'),
      SIGQUIT: process.listeners('SIGQUIT'),
    }
    nodeHost.ignoreInterrupts()
    for (const signal of ['SIGINT', 'SIGQUIT'] as const) {
      const added = process.listeners(signal).filter(listener => !before[signal].includes(listener))
      expect(added).toHaveLength(1)
      expect(added[0](signal)).toBeUndefined()
      process.off(signal, added[0])
    }
  })

  it('creates the file that tells that wt has ended, and ignores a failure', () => {
    nodeHost.touch(join(directory, 'ended'))
    expect(existsSync(join(directory, 'ended'))).toBe(true)
    expect(() => nodeHost.touch(join(directory, 'missing', 'ended'))).not.toThrow()
  })

  it('neither follows a link nor changes a file that is there already', () => {
    writeFileSync(join(directory, 'target'), 'keep')
    symlinkSync(join(directory, 'target'), join(directory, 'link'))
    writeFileSync(join(directory, 'ended'), 'keep')
    nodeHost.touch(join(directory, 'link'))
    nodeHost.touch(join(directory, 'ended'))
    expect(readFileSync(join(directory, 'target'), 'utf8')).toBe('keep')
    expect(readFileSync(join(directory, 'ended'), 'utf8')).toBe('keep')
  })

  it('writes to the terminal and exits', () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    nodeHost.write('wt exited.')
    nodeHost.exit(0)
    expect(write).toHaveBeenCalledWith('wt exited.')
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('neither drops nor waits for keys without a terminal', async () => {
    await expect(nodeHost.discardInput()).resolves.toBeUndefined()
    await expect(nodeHost.waitForKey()).resolves.toBeUndefined()
  })
})

/** A terminal's input that a test types into. */
function terminalInput() {
  return Object.assign(new EventEmitter(), {
    isTTY: true,
    setRawMode: vi.fn(),
  })
}

describe('discardInput', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('switches to raw mode and drops the keys that arrive in a short while, such as an Enter typed while wt ran', async () => {
    vi.useFakeTimers()
    const stdin = terminalInput()
    const discarding = discardInput(stdin as never)
    expect(stdin.setRawMode).toHaveBeenCalledWith(true)
    expect(stdin.listenerCount('data')).toBe(1)
    stdin.emit('data', '\r')
    await vi.advanceTimersByTimeAsync(discardDelay)
    await discarding
    expect(stdin.listenerCount('data')).toBe(0)
    let pressed = false
    const waiting = waitForKey(stdin as never).then(() => {
      pressed = true
    })
    await Promise.resolve()
    expect(pressed).toBe(false)
    stdin.emit('data', 'x')
    await waiting
    expect(pressed).toBe(true)
  })

  it('does nothing without a terminal', async () => {
    const stdin = {
      isTTY: false,
      setRawMode: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
    }
    await discardInput(stdin as never)
    await waitForKey(stdin as never)
    expect(stdin.setRawMode).not.toHaveBeenCalled()
    expect(stdin.on).not.toHaveBeenCalled()
    expect(stdin.once).not.toHaveBeenCalled()
  })
})
