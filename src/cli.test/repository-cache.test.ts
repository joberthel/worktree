import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cli, setupCli } from './harness.js'

const mocks = await vi.hoisted(async () => (await import('./harness.js')).commandMocks())

vi.mock('../operations/commands.js', () => mocks)

const execFileAsync = promisify(execFile)

describe('cLI repository lookups', () => {
  setupCli(mocks)
  let repository: string
  const found: unknown[] = []

  beforeAll(async () => {
    repository = await realpath(await mkdtemp(join(tmpdir(), 'wt-cli-cache-')))
    await execFileAsync('git', ['init', '-q', repository])
  })

  beforeEach(() => {
    found.length = 0
  })

  afterAll(async () => rm(repository, { recursive: true, force: true }))

  /** An operation that looks up the repository of its `cwd` argument, records it, and returns `result`. */
  function looksUp(cwdIndex: number, result: unknown) {
    return async (...args: unknown[]) => {
      const { repositoryInfo } = await import('../git/repository.js')
      found.push(await repositoryInfo(args[cwdIndex] as string))
      return result
    }
  }

  it('shares one lookup between the steps of a command', async () => {
    mocks.resolveEnvironmentName.mockImplementation(looksUp(1, 'topic'))
    mocks.removeEnvironment.mockImplementation(looksUp(1, false))
    await cli('-w', repository, 'rm', 'topic')
    expect(found).toHaveLength(2)
    expect(found[1]).toBe(found[0])
  })

  it('shares one lookup while it completes', async () => {
    mocks.listEnvironmentNames.mockImplementation(looksUp(0, []))
    mocks.runningEnvironmentNames.mockImplementation(looksUp(0, new Set()))
    await cli('__complete', '--', '-w', repository, 'stop', '')
    expect(found).toHaveLength(2)
    expect(found[1]).toBe(found[0])
  })
})
