import process from 'node:process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { processStart } from './process-start.js'

const mocks = vi.hoisted(() => ({
  readFile: vi.fn(),
  run: vi.fn(),
}))
vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile }))
vi.mock('../operations/process.js', () => ({ run: mocks.run }))

beforeEach(() => {
  vi.resetAllMocks()
})

describe('process start on Linux', () => {
  it('reads the start in clock ticks from /proc, also after a command name with spaces and parentheses', async () => {
    mocks.readFile.mockResolvedValue('4242 (node (wt) x) S 1 4242 4242 0 -1 4194560 100 0 0 0 5 2 0 0 20 0 7 0 98765 1000 300\n')
    await expect(processStart(4242, 'linux')).resolves.toBe('98765')
    expect(mocks.readFile).toHaveBeenCalledWith('/proc/4242/stat', 'utf8')
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it.each([
    [
      'the process does not run',
      async () => Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' })),
    ],
    [
      'the stat line is cut short',
      async () => '4242 (node) S 1',
    ],
  ])('returns nothing when %s', async (_case, read) => {
    mocks.readFile.mockImplementation(read)
    await expect(processStart(4242, 'linux')).resolves.toBeUndefined()
  })
})

describe('process start on macOS', () => {
  it('asks ps for the recorded start in UTC and the C locale', async () => {
    mocks.run.mockResolvedValue('Wed Dec  2 13:30:51 2026')
    await expect(processStart(4242, 'darwin')).resolves.toBe('Wed Dec  2 13:30:51 2026')
    expect(mocks.run).toHaveBeenCalledWith('ps', ['-o', 'lstart=', '-p', '4242'], '/', {
      env: expect.objectContaining({ LC_ALL: 'C', TZ: 'UTC0' }),
      timeout: expect.any(Number),
    })
    expect(mocks.readFile).not.toHaveBeenCalled()
  })

  it.each([
    [
      'ps fails',
      async () => Promise.reject(new Error('ps failed (1)')),
    ],
    [
      'ps prints nothing',
      async () => '',
    ],
  ])('returns nothing when %s', async (_case, ps) => {
    mocks.run.mockImplementation(ps)
    await expect(processStart(4242, 'darwin')).resolves.toBeUndefined()
  })
})

it('uses the probe of the current platform by default', async () => {
  mocks.readFile.mockResolvedValue('1 (init) S 0 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 7 0 0\n')
  mocks.run.mockResolvedValue('Wed Dec  2 13:30:51 2026')
  await expect(processStart(1)).resolves.toBe(process.platform === 'linux'
    ? '7'
    : 'Wed Dec  2 13:30:51 2026')
})
