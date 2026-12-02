import type { ConfirmationRequest } from '../confirmation.js'
import type { ManageFixture } from './fixture.js'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeEnvironment, requestConfirmation, resetEnvironment } from '../manage.js'
import { withOperationSignal } from '../process.js'
import { createFixture, removeFixture, withTTY } from './fixture.js'

const mocks = vi.hoisted(() => ({
  git: vi.fn(),
  repositoryInfo: vi.fn(),
  docker: vi.fn(),
  cloneNamedVolumes: vi.fn(),
  resolveSourceVolumes: vi.fn(),
  prepareVolumeCopy: vi.fn(),
  runCompose: vi.fn(),
}))
vi.mock('../../git/repository.js', async original => ({
  ...await original<typeof import('../../git/repository.js')>(),
  git: mocks.git,
  repositoryInfo: mocks.repositoryInfo,
}))
vi.mock('../../docker/compose.js', async original => ({
  ...await original<typeof import('../../docker/compose.js')>(),
  docker: mocks.docker,
  cloneNamedVolumes: mocks.cloneNamedVolumes,
  resolveSourceVolumes: mocks.resolveSourceVolumes,
  prepareVolumeCopy: mocks.prepareVolumeCopy,
  runCompose: mocks.runCompose,
}))

const request: ConfirmationRequest = {
  title: 'Remove worktree feature?',
  details: [
    { label: 'Directory', value: '/worktrees/feature' },
  ],
  note: 'All data will be lost.',
  action: 'Remove',
}

/** Replaces standard input with a stream the test writes to and records standard error. */
function stubTerminal() {
  const input = new PassThrough()
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
  const written: string[] = []
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    written.push(String(chunk))
    return true
  })
  return { input, written }
}

let fixture: ManageFixture

beforeEach(async () => {
  fixture = await createFixture(mocks)
})

afterEach(async () => {
  await removeFixture(fixture)
})

describe('requiring confirmation for rm and reset', () => {
  it('requires a TTY or explicit force and includes affected children in the confirmation', async () => {
    const { source, state, store } = fixture
    await store.save({
      ...state,
      name: 'child',
      sourceProject: state.projectName,
      projectName: 'another',
    })
    await withTTY(false, async () => {
      await expect(removeEnvironment('feature', source)).rejects.toMatchObject({
        code: 'confirmation_required',
        message: expect.stringContaining('requires an interactive terminal'),
      })
      await expect(resetEnvironment('feature', source)).rejects.toMatchObject({ code: 'confirmation_required' })
      // A handler, such as the one of --dry-run, can answer without a terminal.
      const preview = vi.fn().mockResolvedValue(false)
      await expect(removeEnvironment('feature', source, false, preview)).resolves.toBe(false)
      await expect(resetEnvironment('feature', source, false, preview)).resolves.toBe(false)
      expect(preview).toHaveBeenCalledTimes(2)
    })
    await withTTY(true, async () => {
      const decline = vi.fn().mockResolvedValue(false)
      await expect(removeEnvironment('feature', source, false, decline)).resolves.toBe(false)
      expect(decline).toHaveBeenCalledWith(expect.objectContaining({
        details: expect.arrayContaining([
          expect.objectContaining({ value: 'child' }),
        ]),
      }))
      await expect(resetEnvironment('feature', source, false, decline)).resolves.toBe(false)
    })
    expect(mocks.docker).not.toHaveBeenCalled()
  })
})

describe('asking on standard input', () => {
  it('prints the request and accepts yes in any case from standard input', async () => {
    const { input, written } = stubTerminal()
    const answer = requestConfirmation(request)
    input.write('  YES \n')
    await expect(answer).resolves.toBe(true)
    expect(written.join('')).toBe('Remove worktree feature?\n  Directory  /worktrees/feature\nAll data will be lost.\nRemove? [y/N] ')
    const short = requestConfirmation(request)
    input.write('y\n')
    await expect(short).resolves.toBe(true)
  })

  it('treats any other answer as no', async () => {
    const { input } = stubTerminal()
    const answer = requestConfirmation(request)
    input.write('yep\n')
    await expect(answer).resolves.toBe(false)
  })

  it('treats closed standard input as no', async () => {
    const { input } = stubTerminal()
    const answer = requestConfirmation(request)
    input.end()
    await expect(answer).resolves.toBe(false)
  })

  it('stops waiting for an answer when the operation is interrupted', async () => {
    const { written } = stubTerminal()
    const controller = new AbortController()
    const answer = withOperationSignal(controller.signal, async () => requestConfirmation(request))
    await vi.waitFor(() => expect(written).not.toHaveLength(0))
    controller.abort(new Error('interrupted'))
    await expect(answer).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('does not prompt once the operation was interrupted', async () => {
    const { written } = stubTerminal()
    const confirm = vi.fn()
    await expect(withOperationSignal(AbortSignal.abort(new Error('interrupted')), async () => requestConfirmation(request, confirm))).rejects.toThrow('interrupted')
    expect(confirm).not.toHaveBeenCalled()
    expect(written).toEqual([])
  })

  it('leaves the decision to a confirmation handler when one is given', async () => {
    const { written } = stubTerminal()
    const confirm = vi.fn().mockResolvedValue(true)
    await expect(requestConfirmation(request, confirm)).resolves.toBe(true)
    expect(confirm).toHaveBeenCalledWith(request)
    expect(written).toEqual([])
  })
})
