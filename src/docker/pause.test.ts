import { beforeEach, describe, expect, it, vi } from 'vitest'
import { currentSignal, withOperationSignal } from '../operations/process.js'
import { withPausedContainers } from './pause.js'

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
}))
vi.mock('../operations/process.js', async original => ({
  ...await original<typeof import('../operations/process.js')>(),
  run: mocks.run,
}))

describe('pausing the containers that use volumes', () => {
  const cwd = '/source'
  const volumes = ['source-db', 'source-uploads']
  const listing = 'ps --quiet --no-trunc --filter status=running --filter volume=source-db --filter volume=source-uploads'
  /** The log when app and db are paused around the work. */
  const pausedWork = [
    listing,
    'pause app',
    'pause db',
    'work',
    'unpause app db',
  ]
  let log: string[]

  beforeEach(() => {
    vi.resetAllMocks()
    log = []
  })

  /**
   * Answers docker ps with the `running` containers and logs each Docker
   * command. Like run(), a command refuses to start once the operation is
   * interrupted and fails when it is interrupted while it runs.
   */
  function answer(running: string[], during: (command: string) => void = () => {}) {
    mocks.run.mockImplementation(async (_binary: string, args: string[]) => {
      const signal = currentSignal()
      signal?.throwIfAborted()
      const command = args.join(' ')
      log.push(command)
      during(command)
      signal?.throwIfAborted()
      return args[0] === 'ps'
        ? running.join('\n')
        : ''
    })
  }

  /** Work that logs when it runs. */
  async function work() {
    log.push('work')
    return 'copied'
  }

  it('pauses the running containers that mount any of the volumes while the work runs', async () => {
    answer(['app', 'db'])
    await expect(withPausedContainers(volumes, cwd, work)).resolves.toBe('copied')
    expect(log).toEqual(pausedWork)
    expect(mocks.run.mock.calls.every(([binary, , directory]) => binary === 'docker' && directory === cwd)).toBe(true)
  })

  it('pauses nothing when no running container mounts the volumes', async () => {
    answer([])
    await expect(withPausedContainers(volumes, cwd, work)).resolves.toBe('copied')
    expect(log).toEqual([listing, 'work'])
  })

  it('asks Docker nothing without volumes, so it never pauses every running container', async () => {
    answer(['unrelated'])
    await expect(withPausedContainers([], cwd, work)).resolves.toBe('copied')
    expect(log).toEqual(['work'])
  })

  it('unpauses the containers when the work fails', async () => {
    answer(['app', 'db'])
    const failure = new Error('copy failed')
    await expect(withPausedContainers(volumes, cwd, async () => {
      log.push('work')
      throw failure
    })).rejects.toBe(failure)
    expect(log).toEqual(pausedWork)
  })

  it('unpauses the containers when the work is interrupted', async () => {
    answer(['app', 'db'])
    const controller = new AbortController()
    const interrupted = new Error('Interrupted by SIGINT.')
    await expect(withOperationSignal(controller.signal, async () => withPausedContainers(volumes, cwd, async () => {
      log.push('work')
      controller.abort(interrupted)
      throw interrupted
    }))).rejects.toBe(interrupted)
    expect(log).toEqual(pausedWork)
  })

  it('lets an interrupted pause finish, pauses no further container and unpauses the paused one', async () => {
    const controller = new AbortController()
    const interrupted = new Error('Interrupted by SIGINT.')
    answer(['app', 'db'], (command) => {
      if (command === 'pause app')
        controller.abort(interrupted)
    })
    await expect(withOperationSignal(controller.signal, async () => withPausedContainers(volumes, cwd, work))).rejects.toBe(interrupted)
    expect(log).toEqual([listing, 'pause app', 'unpause app'])
  })

  it('leaves a container alone that it could not pause and unpauses the ones it paused', async () => {
    const failure = new Error('docker pause failed (1): Error response from daemon: container db is already paused')
    answer(['app', 'db', 'worker'], (command) => {
      if (command === 'pause db')
        throw failure
    })
    await expect(withPausedContainers(volumes, cwd, work)).rejects.toBe(failure)
    expect(log).toEqual([
      listing,
      'pause app',
      'pause db',
      'unpause app',
    ])
  })
})
