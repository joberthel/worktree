import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fake, resetFake, TerminalShellExecutionCommandLineConfidence } from '../test/vscode.js'
import { executionLifetime, parseWtCommand, startTolerance, TerminalRuns } from './terminal-runs.js'

describe('parseWtCommand', () => {
  const programs = ['wt']

  it.each([
    [
      'wt create feature/checkout',
      { action: 'create', name: 'feature/checkout' },
    ],
    [
      '  wt   create  feature/checkout --from main  ',
      { action: 'create', name: 'feature/checkout' },
    ],
    [
      'wt create --branch feature/x feature/checkout',
      { action: 'create', name: 'feature/checkout' },
    ],
    [
      'wt create "feature/checkout" --format json',
      { action: 'create', name: 'feature/checkout' },
    ],
    [
      'wt reset \'feature/login\' --force',
      { action: 'reset', name: 'feature/login' },
    ],
    [
      'wt reset',
      { action: 'reset', name: undefined },
    ],
    [
      'wt rm feature/login -f',
      { action: 'rm', name: 'feature/login' },
    ],
    [
      '/usr/local/bin/wt rm feature/login',
      { action: 'rm', name: 'feature/login' },
    ],
    [
      'wt.exe rm feature/login',
      { action: 'rm', name: 'feature/login' },
    ],
  ])('reads %s', (line, command) => {
    expect(parseWtCommand(line, programs)).toEqual(command)
  })

  it.each([
    '',
    'wt',
    'wt ls',
    'wt start feature/login',
    'git rm feature/login',
    'wt rm feature/login --dry-run',
    'wt -w ../shop rm feature/login',
    'wt rm feature/login --working-dir=../shop',
    'wt rm feature/login feature/other',
    'cd ../shop && wt rm feature/login',
    'wt rm feature/login; wt ls',
    'wt rm $(wt ls)',
    'wt rm feature/login > log',
  ])('leaves out %j', (line) => {
    expect(parseWtCommand(line, programs)).toBeUndefined()
  })

  it('reads a command of another program name', () => {
    expect(parseWtCommand('wt-dev rm feature/login', ['wt', 'wt-dev'])).toEqual({ action: 'rm', name: 'feature/login' })
  })
})

describe('terminalRuns', () => {
  let time: number
  let runs: TerminalRuns
  let executable: string
  const shop = ['/code/shop', '/code/worktrees/feature--login']

  function match(overrides: Partial<Parameters<TerminalRuns['ran']>[0]> = {}) {
    return runs.ran({
      action: 'rm',
      name: 'feature/login',
      path: '/code/worktrees/feature--login',
      startedAt: time,
      folders: shop,
      ...overrides,
    })
  }

  beforeEach(() => {
    resetFake()
    time = Date.parse('2026-12-04T10:00:00.000Z')
    executable = 'wt'
    runs = new TerminalRuns(() => executable, () => time)
  })

  afterEach(() => {
    runs.dispose()
  })

  it('knows a command that ran in a folder of the repository while wt started the operation', () => {
    const end = fake.shellIntegration.run('wt rm feature/login', '/code/shop')
    const started = time
    expect(match({ startedAt: started - startTolerance })).toBe(true)
    expect(match({ startedAt: started - startTolerance - 1 })).toBe(false)
    expect(match({ name: 'feature/other' })).toBe(false)
    expect(match({ action: 'reset' })).toBe(false)
    expect(match({
      folders: ['/code/api'],
    })).toBe(false)
    time += 60_000
    end()
    expect(match({ startedAt: started + 60_000 })).toBe(true)
    expect(match({ startedAt: started + 60_001 })).toBe(false)
  })

  it('takes wt reset without a name for the environment whose worktree it runs in', () => {
    fake.shellIntegration.run('wt reset', '/code/worktrees/feature--login/src', TerminalShellExecutionCommandLineConfidence.Medium)
    expect(match({ action: 'reset' })).toBe(true)
    expect(match({ action: 'reset', path: '/code/worktrees/feature--other' })).toBe(false)
    expect(match({ action: 'reset', path: null })).toBe(false)
  })

  it('takes the program name of the wt.path setting', () => {
    executable = '/opt/wt/bin/wt-dev'
    fake.shellIntegration.run('wt-dev rm feature/login', '/code/shop')
    fake.shellIntegration.run('wt rm feature/login', '/code/shop')
    expect(match()).toBe(true)
  })

  it('ignores a guessed command line, an unknown folder, another command, and the end of a command it did not keep', () => {
    fake.shellIntegration.run('wt rm feature/login', '/code/shop', TerminalShellExecutionCommandLineConfidence.Low)
    fake.shellIntegration.run('wt rm feature/login')
    fake.shellIntegration.run('wt ls', '/code/shop')()
    expect(match()).toBe(false)
  })

  it('forgets the commands of a terminal that is closed while they run', () => {
    const terminal = {}
    fake.shellIntegration.run('wt rm feature/login', '/code/shop', TerminalShellExecutionCommandLineConfidence.High, terminal)
    fake.shellIntegration.run('wt rm feature/login', '/code/api')
    fake.terminalClosed.fire(terminal as never)
    expect(match()).toBe(false)
    expect(match({
      folders: ['/code/api'],
    })).toBe(true)
  })

  it('forgets commands that ended long ago, and all of them when disposed', () => {
    const started = time
    fake.shellIntegration.run('wt rm feature/old', '/code/shop')()
    fake.shellIntegration.run('wt rm feature/login', '/code/shop')
    time += executionLifetime
    fake.shellIntegration.run('wt create feature/new', '/code/shop')
    expect(match({ name: 'feature/old', startedAt: started })).toBe(true)
    time += 1
    fake.shellIntegration.run('wt create feature/newer', '/code/shop')
    expect(match({ name: 'feature/old', startedAt: started })).toBe(false)
    expect(match({ startedAt: started })).toBe(true)
    runs.dispose()
    expect(match({ startedAt: started })).toBe(false)
    fake.shellIntegration.run('wt rm feature/login', '/code/shop')
    expect(match()).toBe(false)
  })
})
