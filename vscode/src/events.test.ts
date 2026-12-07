import type * as vscode from 'vscode'
import type { Environment, MainCheckout, Wt } from './cli.js'
import type { EventsProcess } from './events.js'
import type { Repository } from './repositories.js'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mainCheckout } from '../test/tree.js'
import { FakeLog, FakeTreeView } from '../test/vscode.js'
import { ContainerEvents, eventDelay, eventsArguments, maxRestartDelay, replayMargin, restartDelay, workingRun } from './events.js'
import { EnvironmentStore } from './store.js'

/** A stream that emits what a test writes to it, right away. */
class FakeStream extends EventEmitter {
  encoding?: string

  setEncoding(encoding: string) {
    this.encoding = encoding
    return this
  }
}

/** A `docker events` process that a test controls. */
class FakeProcess extends EventEmitter {
  readonly stdout = new FakeStream()
  readonly stderr = new FakeStream()
  killed = false

  kill() {
    this.killed = true
    return true
  }

  /** Prints events, one JSON object per line, as `docker events --format '{{json .}}'` does. */
  print(text: string) {
    this.stdout.emit('data', text)
  }
}

function event(project: string, action = 'start', workingDir = `/code/worktrees/${project}`) {
  return `${JSON.stringify({
    Type: 'container',
    Action: action,
    Actor: {
      ID: 'abc',
      Attributes: {
        'com.docker.compose.project': project,
        'com.docker.compose.project.working_dir': workingDir,
        'name': `${project}-app-1`,
      },
    },
  })}\n`
}

function repository(name: string): Repository {
  return {
    commonDir: `/code/${name}/.git`,
    realCommonDir: `/code/${name}/.git`,
    name,
    cwd: `/code/${name}`,
    folders: [`/code/${name}`],
  }
}

function environment(name: string, overrides: Partial<Environment> = {}): Environment {
  return {
    name,
    branch: name,
    path: `/code/worktrees/${name}`,
    status: 'ready',
    dockerStatus: 'running',
    projectName: `wt-${name.replace('/', '--')}`,
    url: null,
    ...overrides,
  }
}

/** What `wt ls` reports for each repository folder: its environments, or the error it fails with. */
let environments: Record<string, Environment[] | Error>

/** What `wt info --main` reports for each repository folder. Without an answer, the repository has no main checkout row. */
let mains: Record<string, MainCheckout | Error>

async function setup({ visible = true } = {}) {
  const list = vi.fn<Wt['list']>(async (cwd) => {
    const result = environments[cwd] ?? []
    if (result instanceof Error)
      throw result
    return result
  })
  const store = new EnvironmentStore({
    list,
    info: async () => Promise.reject(new Error('wt info was not expected')),
    main: async (cwd) => {
      const result = mains[cwd]
      if (result instanceof Error)
        throw result
      return result ?? undefined as unknown as MainCheckout
    },
  })
  store.setRepositories(Object.keys(environments).map(cwd => repository(cwd.split('/').at(-1) as string)))
  await store.refresh()
  list.mockClear()
  const refreshEnvironments = vi.spyOn(store, 'refreshEnvironments')
  const view = new FakeTreeView('wt.environments', { treeDataProvider: undefined })
  view.visible = visible
  const log = new FakeLog()
  const processes: FakeProcess[] = []
  const spawn = vi.fn((_args: readonly string[]) => {
    const child = new FakeProcess()
    processes.push(child)
    return child as unknown as EventsProcess
  })
  const events = new ContainerEvents(store, view, log as unknown as vscode.LogOutputChannel, spawn)
  return {
    store,
    list,
    refreshEnvironments,
    view,
    log,
    processes,
    spawn,
    events,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  mains = {}
  environments = {
    '/code/shop': [
      environment('feature/login'),
      environment('fix/cart'),
      environment('feature/checkout', { status: 'creating', dockerStatus: 'missing' }),
    ],
  }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('containerEvents', () => {
  it('runs docker events for Compose containers while the view is visible and lists environments', async () => {
    const { view, processes, spawn, events, log } = await setup({ visible: false })
    expect(spawn).not.toHaveBeenCalled()
    view.setVisible(true)
    expect(spawn).toHaveBeenCalledWith(eventsArguments)
    expect(eventsArguments).toEqual(expect.arrayContaining([
      'events',
      '--format',
      '{{json .}}',
      'type=container',
      'label=com.docker.compose.project',
      'event=health_status',
    ]))
    expect(eventsArguments).not.toContain('event=exec_start')
    expect(processes[0].stdout.encoding).toBe('utf8')
    expect(log.lines).toEqual([`debug docker ${eventsArguments.join(' ')}`])
    view.setVisible(true)
    expect(spawn).toHaveBeenCalledTimes(1)
    view.setVisible(false)
    expect(processes[0].killed).toBe(true)
    events.dispose()
  })

  it('stops docker events when the last environment is gone, and does not start without one', async () => {
    const { store, processes, spawn, events } = await setup()
    expect(spawn).toHaveBeenCalledTimes(1)
    environments['/code/shop'] = []
    await store.refresh()
    expect(processes[0].killed).toBe(true)
    events.dispose()
    environments = { '/code/shop': [] }
    const empty = await setup()
    expect(empty.spawn).not.toHaveBeenCalled()
    empty.events.dispose()
  })

  it('refreshes the environments of the Compose projects in the events once the events stop for a moment', async () => {
    const { processes, refreshEnvironments, list, events } = await setup()
    const [child] = processes
    child.print(event('wt-feature--login'))
    child.print(`${event('wt-fix--cart', 'die').slice(0, 20)}`)
    await vi.advanceTimersByTimeAsync(eventDelay - 1)
    child.print(`${event('wt-fix--cart', 'die').slice(20)}not json\nnull\n{}\n{"Actor":{}}\n{"Actor":{"Attributes":{"com.docker.compose.project":7}}}\n${event('sw-trunk')}${event('wt-feature--checkout')}`)
    await vi.advanceTimersByTimeAsync(eventDelay - 1)
    expect(refreshEnvironments).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(refreshEnvironments.mock.calls).toEqual([
      [
        '/code/shop/.git',
        new Set(['feature/login', 'fix/cart']),
      ],
    ])
    expect(list).toHaveBeenCalledTimes(1)
    child.print(event('sw-trunk'))
    await vi.advanceTimersByTimeAsync(eventDelay)
    expect(refreshEnvironments).toHaveBeenCalledTimes(1)
    events.dispose()
  })

  it('refreshes every repository that lists the Compose project', async () => {
    environments = {
      '/code/shop': [
        environment('swagexample/feature/checkout', { projectName: 'wt-shop-swagexample' }),
      ],
      '/code/swagexample': [
        environment('feature/checkout', { projectName: 'wt-shop-swagexample' }),
      ],
    }
    const { processes, refreshEnvironments, events } = await setup()
    processes[0].print(event('wt-shop-swagexample', 'health_status: healthy'))
    await vi.advanceTimersByTimeAsync(eventDelay)
    expect(refreshEnvironments.mock.calls).toEqual([
      [
        '/code/shop/.git',
        new Set(['swagexample/feature/checkout']),
      ],
      [
        '/code/swagexample/.git',
        new Set(['feature/checkout']),
      ],
    ])
    events.dispose()
  })

  it('refreshes a repository whose main checkout has the Compose project, or before it has one, runs it in its project directory', async () => {
    environments = {
      '/code/shop': [
        environment('feature/login'),
      ],
      '/code/api': [],
      '/code/docs': [],
    }
    mains = {
      '/code/shop': mainCheckout(),
      '/code/api': mainCheckout({
        path: '/code/api',
        projectDirectory: '/code/api',
        projectName: null,
        dockerStatus: 'missing',
        containers: [],
      }),
      '/code/docs': new Error('Cannot connect to the Docker daemon.'),
    }
    const { processes, refreshEnvironments, events } = await setup()
    processes[0].print(event('shop', 'die', '/code/shop'))
    processes[0].print(event('wt-feature--login'))
    await vi.advanceTimersByTimeAsync(eventDelay)
    expect(refreshEnvironments.mock.calls).toEqual([
      [
        '/code/shop/.git',
        new Set(['feature/login']),
      ],
    ])
    processes[0].print(event('api', 'create', '/code/api'))
    processes[0].print(event('other', 'create', '/code/other'))
    await vi.advanceTimersByTimeAsync(eventDelay)
    expect(refreshEnvironments.mock.calls.at(-1)).toEqual([
      '/code/api/.git',
      new Set(),
    ])
    expect(refreshEnvironments).toHaveBeenCalledTimes(2)
    events.dispose()
  })

  it('watches a repository that has only its main checkout', async () => {
    environments = { '/code/shop': [] }
    mains = {
      '/code/shop': mainCheckout(),
    }
    const { spawn, events } = await setup()
    expect(spawn).toHaveBeenCalledTimes(1)
    events.dispose()
  })

  it('starts docker events again after a growing wait and logs only the first of several failures', async () => {
    const { processes, spawn, log, events } = await setup()
    processes[0].stderr.emit('data', 'Cannot connect to the Docker daemon. ')
    processes[0].stderr.emit('data', 'Is the docker daemon running?\n')
    processes[0].emit('close', 1, null)
    expect(log.lines.slice(1)).toEqual([
      'warn Container changes do not refresh the Worktrees view until docker events runs again. docker events exited with code 1: Cannot connect to the Docker daemon. Is the docker daemon running?',
    ])
    // Each run fails right after it started, so the wait doubles up to its maximum.
    const waits = [1, 2, 4, 8, 16, 32].map(factor => factor * restartDelay).concat(maxRestartDelay, maxRestartDelay)
    for (const [index, wait] of waits.entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(spawn).toHaveBeenCalledTimes(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(spawn).toHaveBeenCalledTimes(index + 2)
      processes[index + 1].emit('error', new Error('spawn docker ENOENT'))
      processes[index + 1].emit('close', -2, null)
    }
    expect(log.lines.filter(line => line.startsWith('warn'))).toHaveLength(1)
    events.dispose()
  })

  it('logs a failure again once docker events had worked for a while, and waits the shortest time again', async () => {
    const { processes, spawn, log, events } = await setup()
    processes[0].emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(restartDelay)
    await vi.advanceTimersByTimeAsync(workingRun)
    processes[1].emit('close', null, 'SIGKILL')
    expect(log.lines.filter(line => line.startsWith('warn'))).toEqual([
      'warn Container changes do not refresh the Worktrees view until docker events runs again. docker events exited with code 1',
      'warn Container changes do not refresh the Worktrees view until docker events runs again. docker events was ended by SIGKILL',
    ])
    await vi.advanceTimersByTimeAsync(restartDelay)
    expect(spawn).toHaveBeenCalledTimes(3)
    events.dispose()
  })

  it('asks Docker to replay the events since the last working run ended', async () => {
    const { processes, spawn, events } = await setup()
    vi.setSystemTime(new Date('2026-12-03T10:00:00.000Z'))
    processes[0].emit('close', 1, null)
    const since = String(Math.floor((Date.parse('2026-12-03T10:00:00.000Z') - replayMargin) / 1000))
    await vi.advanceTimersByTimeAsync(restartDelay)
    expect(spawn).toHaveBeenLastCalledWith([...eventsArguments, '--since', since])
    processes[1].emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(2 * restartDelay)
    expect(spawn).toHaveBeenLastCalledWith([...eventsArguments, '--since', since])
    events.dispose()
  })

  it('refreshes everything once when docker events works again after failures, and not while it keeps failing', async () => {
    const { processes, spawn, list, events } = await setup()
    processes[0].emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(restartDelay)
    await vi.advanceTimersByTimeAsync(workingRun / 2)
    processes[1].emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(2 * restartDelay)
    expect(spawn).toHaveBeenCalledTimes(3)
    expect(list).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(workingRun)
    expect(list).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3 * workingRun)
    expect(list).toHaveBeenCalledTimes(1)
    processes[2].emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(restartDelay)
    expect(spawn.mock.lastCall?.[0]).toContain('--since')
    events.dispose()
  })

  it('does not refresh when docker events keeps working', async () => {
    const { list, spawn, events } = await setup()
    await vi.advanceTimersByTimeAsync(3 * workingRun)
    expect(list).not.toHaveBeenCalled()
    expect(spawn).toHaveBeenCalledTimes(1)
    events.dispose()
  })

  it('keeps watching while wt ls fails, so the view recovers when Docker answers again', async () => {
    const { store, processes, spawn, list, events } = await setup()
    const listed = environments['/code/shop']
    environments['/code/shop'] = new Error('docker ps failed (1): Cannot connect to the Docker daemon')
    processes[0].print(event('wt-feature--login', 'die'))
    await vi.advanceTimersByTimeAsync(eventDelay)
    expect(store.list()[0].error?.message).toBe('docker ps failed (1): Cannot connect to the Docker daemon')
    expect(processes[0].killed).toBe(false)
    processes[0].emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(restartDelay)
    expect(spawn).toHaveBeenCalledTimes(2)
    environments['/code/shop'] = listed
    list.mockClear()
    await vi.advanceTimersByTimeAsync(workingRun)
    expect(list).toHaveBeenCalledTimes(1)
    expect(store.list()[0].environments).toEqual(listed)
    events.dispose()
  })

  it('watches a repository whose wt ls fails from the start', async () => {
    environments = {
      '/code/shop': new Error('docker ps failed (1): Cannot connect to the Docker daemon'),
    }
    const { spawn, events } = await setup()
    expect(spawn).toHaveBeenCalledTimes(1)
    events.dispose()
  })

  it('stops waiting for a restarted docker events to work when it is disposed', async () => {
    const { processes, list, events } = await setup()
    processes[0].emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(restartDelay)
    events.dispose()
    expect(processes[1].killed).toBe(true)
    await vi.advanceTimersByTimeAsync(2 * workingRun)
    expect(list).not.toHaveBeenCalled()
  })

  it('reports a docker that cannot be started', async () => {
    const { processes, log, events } = await setup()
    processes[0].emit('error', new Error('spawn docker ENOENT'))
    expect(log.lines.at(-1)).toBe('warn Container changes do not refresh the Worktrees view until docker events runs again. Could not run docker events: spawn docker ENOENT')
    events.dispose()
  })

  it('refreshes once when the view is shown again, because it missed the events in the meantime', async () => {
    const { view, list, spawn, events } = await setup()
    expect(list).not.toHaveBeenCalled()
    view.setVisible(false)
    view.setVisible(true)
    expect(spawn).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(list).toHaveBeenCalledTimes(1)
    view.setVisible(true)
    expect(list).toHaveBeenCalledTimes(1)
    events.dispose()
  })

  it('refreshes when the view is first shown after it listed environments while hidden', async () => {
    const { view, list, events } = await setup({ visible: false })
    view.setVisible(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(list).toHaveBeenCalledTimes(1)
    events.dispose()
  })

  it('does not refresh when the environments appear while the view is shown', async () => {
    environments = { '/code/shop': [] }
    const { store, list, spawn, events } = await setup()
    environments = {
      '/code/shop': [
        environment('feature/login'),
      ],
    }
    await store.refresh()
    list.mockClear()
    expect(spawn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(list).not.toHaveBeenCalled()
    events.dispose()
  })

  it('ignores the end of a docker events that it stopped itself', async () => {
    const { view, processes, spawn, log, events } = await setup()
    view.setVisible(false)
    processes[0].emit('close', null, 'SIGTERM')
    await vi.advanceTimersByTimeAsync(maxRestartDelay)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(log.lines.filter(line => line.startsWith('warn'))).toEqual([])
    events.dispose()
  })

  it('stops everything on dispose', async () => {
    const { store, view, processes, spawn, refreshEnvironments, events } = await setup()
    processes[0].print(event('wt-feature--login'))
    events.dispose()
    expect(processes[0].killed).toBe(true)
    processes[0].print(event('wt-fix--cart'))
    await vi.advanceTimersByTimeAsync(maxRestartDelay)
    expect(refreshEnvironments).not.toHaveBeenCalled()
    view.setVisible(false)
    view.setVisible(true)
    await store.refresh()
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('does not start again after dispose while it waits to restart', async () => {
    const { processes, spawn, events } = await setup()
    processes[0].emit('close', 1, null)
    events.dispose()
    await vi.advanceTimersByTimeAsync(maxRestartDelay)
    expect(spawn).toHaveBeenCalledTimes(1)
  })
})
