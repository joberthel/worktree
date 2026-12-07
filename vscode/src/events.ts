import type { Readable } from 'node:stream'
import type * as vscode from 'vscode'
import type { EnvironmentStore, MainResult } from './store.js'
import { spawn } from 'node:child_process'
import { showsDetails } from './environments.js'

/** The label that names a container's Compose project. */
const projectLabel = 'com.docker.compose.project'

/** The label that names the project directory of a container's Compose project. */
const workingDirLabel = 'com.docker.compose.project.working_dir'

/**
 * The container events that change what the view shows. Health checks cause
 * `exec_*` events every few seconds, so those are left out. Docker matches
 * `health_status` with `health_status: healthy` and the other results.
 */
const actions = [
  'create',
  'start',
  'restart',
  'pause',
  'unpause',
  'die',
  'stop',
  'destroy',
  'health_status',
]

/** `docker events` for Compose containers, one JSON object per line. */
export const eventsArguments = [
  'events',
  '--format',
  '{{json .}}',
  '--filter',
  'type=container',
  '--filter',
  `label=${projectLabel}`,
  ...actions.flatMap(action => ['--filter', `event=${action}`]),
]

/** Wait this long after the last event before refreshing, so a burst of events causes one refresh. */
export const eventDelay = 500

/** Wait this long before starting `docker events` again after it ended. The wait doubles with each failure in a row. */
export const restartDelay = 1000

/** The longest wait before starting `docker events` again. */
export const maxRestartDelay = 60_000

/**
 * After running this long, `docker events` counts as working: Docker
 * answers. The wait starts over, and the next failure is logged again.
 */
export const workingRun = 10_000

/**
 * After a run ended, the next one asks Docker to replay the events since
 * this long before, in case the last ones did not arrive or Docker's clock is
 * a little behind. Replaying an event twice only refreshes once more.
 */
export const replayMargin = 5000

/** The parts of a child process the watcher uses. */
export interface EventsProcess {
  readonly stdout: Readable
  readonly stderr: Readable
  on: ((event: 'error', listener: (error: Error) => void) => unknown)
    & ((event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void) => unknown)
  kill: () => unknown
}

/** Starts `docker events` with the given arguments. */
export type SpawnEvents = (args: readonly string[]) => EventsProcess

/** Runs `docker` from the PATH, as wt does. */
function spawnDocker(args: readonly string[]): EventsProcess {
  return spawn('docker', [...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

/** A label of the container of an event, if it is a string. */
function label(attributes: Record<string, unknown> | undefined, name: string) {
  const value = attributes?.[name]
  return typeof value === 'string'
    ? value
    : undefined
}

/** The Compose project of a line of `docker events` and its project directory, as far as it names them. */
function projectOf(line: string): { project?: string, workingDir?: string } {
  try {
    const event = JSON.parse(line) as { Actor?: { Attributes?: Record<string, unknown> } }
    const attributes = event.Actor?.Attributes
    return {
      project: label(attributes, projectLabel),
      workingDir: label(attributes, workingDirLabel),
    }
  }
  catch {
    return {}
  }
}

/** Whether an event of a container of `project`, which runs in `workingDir`, changes the main checkout. */
function isMainProject(main: MainResult | undefined, project: string, workingDir: string | undefined) {
  return main !== undefined && !(main instanceof Error) && (main.projectName === project || main.projectDirectory === workingDir)
}

/** Why a run of `docker events` ended, from its exit and the end of its error output. */
function exitReason(code: number | null, signal: NodeJS.Signals | null, stderr: string) {
  const reason = code === null
    ? `docker events was ended by ${signal}`
    : `docker events exited with code ${code}`
  const output = stderr.trim()
  return output === ''
    ? reason
    : `${reason}: ${output}`
}

/**
 * Runs `docker events` while the Worktrees view is visible and lists
 * environments or a main checkout, or shows why `wt ls` failed, and
 * refreshes the environments whose containers change: their repository's
 * `wt ls` and `wt info --main`, and their own `wt info`. A change of the
 * containers of a main checkout refreshes its repository. When `docker events` ends, it starts again after a wait that
 * grows with each failure in a row, and Docker replays what it missed.
 */
export class ContainerEvents implements vscode.Disposable {
  private process?: EventsProcess
  private active = false
  /** Whether the view was hidden while it had something to watch, so changes may have gone unnoticed. */
  private missed = false
  /** How many runs in a row ended before they counted as working. Only the first one is logged. */
  private failures = 0
  /** When the last working run ended. The runs after it ask Docker to replay the events since then. */
  private endedAt?: number
  private restartTimer?: ReturnType<typeof setTimeout>
  private workingTimer?: ReturnType<typeof setTimeout>
  private flushTimer?: ReturnType<typeof setTimeout>
  /** The environments to refresh, by the common Git directory of their repository. */
  private readonly pending = new Map<string, Set<string>>()
  private readonly subscriptions: Array<{ dispose: () => unknown }>

  constructor(
    private readonly store: EnvironmentStore,
    private readonly view: Pick<vscode.TreeView<unknown>, 'visible' | 'onDidChangeVisibility'>,
    private readonly log: vscode.LogOutputChannel,
    private readonly spawnEvents: SpawnEvents = spawnDocker,
  ) {
    this.subscriptions = [
      store.onDidChange(() => this.update()),
      view.onDidChangeVisibility(() => this.update()),
    ]
    this.update()
  }

  dispose() {
    for (const subscription of this.subscriptions)
      subscription.dispose()
    this.active = false
    this.stop()
  }

  /**
   * Starts or stops `docker events` when the view is shown or hidden, or the
   * environments change. It keeps running while `wt ls` fails, which it does
   * while Docker is down, so the view recovers once Docker answers again.
   * When the view is shown after it was hidden while it had something to
   * watch, it refreshes once, because changes went unnoticed.
   */
  private update() {
    const watched = this.store.list().some(({ environments = [], error, main }) => environments.length > 0 || error !== undefined || main !== undefined)
    if (watched && !this.view.visible)
      this.missed = true
    const active = watched && this.view.visible
    if (active === this.active)
      return
    this.active = active
    if (!active) {
      this.stop()
      return
    }
    this.start()
    if (this.missed) {
      this.missed = false
      void this.store.refresh()
    }
  }

  private start() {
    const args = this.endedAt === undefined
      ? eventsArguments
      : [
          ...eventsArguments,
          '--since',
          String(Math.floor((this.endedAt - replayMargin) / 1000)),
        ]
    const child = this.spawnEvents(args)
    this.process = child
    this.workingTimer = setTimeout(() => this.working(), workingRun)
    this.log.debug(`docker ${args.join(' ')}`)
    let buffer = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      // A process that was stopped can still deliver what it printed before.
      if (child !== this.process)
        return
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop() as string
      for (const line of lines)
        this.received(line)
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-2000)
    })
    child.on('error', error => this.ended(child, `Could not run docker events: ${error.message}`))
    child.on('close', (code, signal) => this.ended(child, exitReason(code, signal, stderr)))
  }

  /** Stops watching. A refresh when the view is shown again makes up for what it misses. */
  private stop() {
    clearTimeout(this.restartTimer)
    clearTimeout(this.workingTimer)
    clearTimeout(this.flushTimer)
    this.restartTimer = undefined
    this.workingTimer = undefined
    this.flushTimer = undefined
    this.endedAt = undefined
    this.pending.clear()
    const child = this.process
    this.process = undefined
    child?.kill()
  }

  /**
   * The run has lasted long enough to count as working. When runs failed
   * before it, Docker answers again, so the whole view refreshes once: while
   * Docker was down, `wt ls` failed, and the replayed events do not cover a
   * restart of Docker itself. Refreshing after each restart instead would
   * fail while Docker is down.
   */
  private working() {
    this.workingTimer = undefined
    if (this.failures === 0)
      return
    this.failures = 0
    this.endedAt = undefined
    void this.store.refresh()
  }

  /**
   * Starts `docker events` again after a wait. Docker may be missing or its
   * daemon down, so only the first of several failures in a row is logged.
   */
  private ended(child: EventsProcess, reason: string) {
    if (child !== this.process)
      return
    this.process = undefined
    clearTimeout(this.workingTimer)
    this.workingTimer = undefined
    if (this.failures === 0) {
      this.endedAt = Date.now()
      this.log.warn(`Container changes do not refresh the Worktrees view until docker events runs again. ${reason}`)
    }
    const delay = Math.min(restartDelay * 2 ** this.failures, maxRestartDelay)
    this.failures++
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      this.start()
    }, delay)
  }

  /**
   * Notes the environments of the event's Compose project. Several
   * repositories can list the same project, such as a nested repository and
   * its host. Environments that are being set up are left out: wt refreshes
   * them through their state files. It notes the repositories whose main
   * checkout has the project, or before it has one, whose project directory
   * the project runs in, with no environment.
   */
  private received(line: string) {
    const { project, workingDir } = projectOf(line)
    if (project === undefined)
      return
    const affected = this.store.list().flatMap(({ repository, environments = [], main }) => [
      ...environments
        .filter(environment => environment.projectName === project && showsDetails(environment))
        .map(({ name }): { commonDir: string, name?: string } => ({ commonDir: repository.commonDir, name })),
      ...isMainProject(main, project, workingDir)
        ? [
            { commonDir: repository.commonDir },
          ]
        : [],
    ])
    if (affected.length === 0)
      return
    for (const { commonDir, name } of affected) {
      const names = this.pending.get(commonDir) ?? new Set<string>()
      this.pending.set(commonDir, name === undefined
        ? names
        : names.add(name))
    }
    clearTimeout(this.flushTimer)
    this.flushTimer = setTimeout(() => this.flush(), eventDelay)
  }

  private flush() {
    this.flushTimer = undefined
    const pending = [...this.pending]
    this.pending.clear()
    for (const [commonDir, names] of pending)
      void this.store.refreshEnvironments(commonDir, names)
  }
}
