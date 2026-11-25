import type { ProgressEvent, ProgressReporter } from '../operations/progress.js'
import React from 'react'

export interface HookLogLine {
  text: string
  stream: 'stdout' | 'stderr'
}

export interface HookLogState {
  label: string
  active: boolean
  lines: HookLogLine[]
  tail: string
  tailStream: 'stdout' | 'stderr'
}

export interface ProgressState {
  steps: Exclude<ProgressEvent, { status: 'log' }>[]
  current?: string
  hook: HookLogState
}

const emptyHook: HookLogState = {
  label: '',
  active: false,
  lines: [],
  tail: '',
  tailStream: 'stdout',
}
const maxStoredHookLines = 500

function isHookLabel(label: string) {
  return label.startsWith('Running before_start hook') || label.startsWith('Running after_start hook')
}

function appendHookOutput(hook: HookLogState, event: Extract<ProgressEvent, { status: 'log' }>): HookLogState {
  const cleaned = event.text
    // ANSI CSI control sequences are emitted by many hooks; the ranges follow ECMA-48.
    // eslint-disable-next-line no-control-regex, regexp/no-obscure-range
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n/g, '\n')
  const startsOutput = hook.label !== event.label
  const lines = startsOutput && hook.label.length > 0
    ? [
        ...hook.lines,
        ...(hook.tail
          ? [
              { text: hook.tail, stream: hook.tailStream },
            ]
          : []),
        { text: `--- ${event.label} ---`, stream: 'stdout' as const },
      ]
    : [...hook.lines]
  const initialTail = !startsOutput && hook.tailStream === event.stream
    ? hook.tail
    : ''
  if (!startsOutput && hook.tail && hook.tailStream !== event.stream)
    lines.push({ text: hook.tail, stream: hook.tailStream })
  const parts = `${initialTail}${cleaned}`.split('\n')
  for (const part of parts.slice(0, -1))
    lines.push({ text: part.split('\r').at(-1) ?? '', stream: event.stream })
  return {
    ...hook,
    label: event.label,
    active: true,
    lines: lines.slice(-maxStoredHookLines),
    tail: parts.at(-1)?.split('\r').at(-1) ?? '',
    tailStream: event.stream,
  }
}

function finishHook(hook: HookLogState, event: Exclude<ProgressEvent, { status: 'log' }>) {
  const lines = hook.tail
    ? [
        ...hook.lines,
        { text: hook.tail, stream: hook.tailStream },
      ]
    : hook.lines
  return {
    ...hook,
    active: false,
    lines: lines.slice(-maxStoredHookLines),
    tail: '',
    ...(event.status === 'failed'
      ? {
          label: event.label.replace(/^Running /, 'Failed '),
        }
      : {
          label: event.label.replace(/^Running /, 'Completed '),
        }),
  }
}

function updateProgress(previous: ProgressState, event: ProgressEvent): ProgressState {
  if (event.status === 'log') {
    return {
      ...previous,
      hook: appendHookOutput(previous.hook, event),
    }
  }

  if (event.status === 'started') {
    let hook = previous.hook
    if (isHookLabel(event.label)) {
      const lines = [...hook.lines]
      if (hook.label.length > 0) {
        if (hook.tail)
          lines.push({ text: hook.tail, stream: hook.tailStream })
        lines.push({ text: `--- ${event.label.replace(/^Running /, '')} ---`, stream: 'stdout' })
      }
      hook = {
        label: event.label,
        active: true,
        lines: lines.slice(-maxStoredHookLines),
        tail: '',
        tailStream: 'stdout',
      }
    }
    return {
      ...previous,
      current: event.label,
      hook,
    }
  }

  const hook = event.label === previous.hook.label && previous.hook.active
    ? finishHook(previous.hook, event)
    : previous.hook
  return {
    steps: [...previous.steps, event],
    hook,
    ...(previous.current === undefined
      ? {}
      : { current: undefined }),
  }
}

export function useProgress() {
  const [progress, setProgress] = React.useState<ProgressState>({ steps: [], hook: emptyHook })
  const pendingLogsRef = React.useRef<Extract<ProgressEvent, { status: 'log' }>[]>([])
  const logTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const flushLogs = React.useCallback(() => {
    if (logTimerRef.current !== undefined) {
      clearTimeout(logTimerRef.current)
      logTimerRef.current = undefined
    }
    const events = pendingLogsRef.current
    pendingLogsRef.current = []
    if (events.length > 0) {
      setProgress(previous => events.reduce(updateProgress, previous))
    }
  }, [])

  React.useEffect(() => () => {
    if (logTimerRef.current !== undefined)
      clearTimeout(logTimerRef.current)
  }, [])

  const report = React.useCallback<ProgressReporter>((event) => {
    if (event.status === 'log') {
      pendingLogsRef.current.push(event)
      if (logTimerRef.current === undefined) {
        logTimerRef.current = setTimeout(flushLogs, 80)
      }
      return
    }
    flushLogs()
    setProgress(previous => updateProgress(previous, event))
  }, [flushLogs])
  return { progress, report }
}
