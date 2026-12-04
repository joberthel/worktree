import { beforeEach, describe, expect, it } from 'vitest'
import { inspect, login, run } from '../../test/inspect.js'
import { info } from '../../test/tree.js'
import { fake, ProgressLocation, resetFake } from '../../test/vscode.js'
import { WtError } from '../cli.js'

beforeEach(() => {
  resetFake()
})

describe('show details', () => {
  it('shows what wt info prints in an editor, and shows in the status bar that wt info runs', async () => {
    const context = inspect(info())
    let progress: unknown
    context.documents.show.mockImplementation(async () => {
      progress = fake.progress.map(({ options, finished }) => ({ options, finished }))
    })
    await run('wt.showDetails', login)
    expect(context.documents.show).toHaveBeenCalledWith(login.repository, 'feature/login')
    expect(progress).toEqual([
      {
        options: { location: ProgressLocation.Window, title: 'wt info feature/login' },
        finished: false,
      },
    ])
    expect(fake.progress[0].finished).toBe(true)
    expect(context.reportError).not.toHaveBeenCalled()
  })

  it('reports why wt info failed', async () => {
    const context = inspect(info())
    const error = new WtError('error', 'Worktree feature/gone is not managed by wt.')
    context.documents.show.mockRejectedValue(error)
    await run('wt.showDetails', login)
    expect(context.reportError).toHaveBeenCalledWith('Show Details of feature/login', error, {
      node: login,
      retry: expect.any(Function),
    })
    context.documents.show.mockResolvedValue(undefined)
    await context.reportError.mock.calls[0][2].retry?.()
    expect(context.documents.show).toHaveBeenCalledTimes(2)
    expect(context.reportError).toHaveBeenCalledTimes(1)
  })

  it('acts on the environment of this window when it runs from the Command Palette', async () => {
    const context = inspect(info())
    await run('wt.showDetails')
    expect(context.documents.show).not.toHaveBeenCalled()
    context.current.mockReturnValue(login)
    await run('wt.showDetails')
    expect(context.documents.show).toHaveBeenCalledWith(login.repository, 'feature/login')
  })
})
