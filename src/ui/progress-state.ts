import type { ProgressEvent } from '../operations/progress.js'

export interface HookLogLine {
  text: string
  stream: 'stdout' | 'stderr'
}

export interface HookLogState {
  label: string
  active: boolean
  lines: HookLogLine[]
  tail: string
  carriageReturn?: boolean
  tailStream: 'stdout' | 'stderr'
}

export interface ProgressState {
  steps: Exclude<ProgressEvent, { status: 'log' }>[]
  current?: string
  hook: HookLogState
}

export const emptyHook: HookLogState = {
  label: '',
  active: false,
  lines: [],
  tail: '',
  tailStream: 'stdout',
}
const maxStoredHookLines = 500

export function isHookLabel(label: string) {
  return /^Running (?:worktree|source)\.(?:before|after)_create hook/.test(label)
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
  const parts = `${initialTail}${hook.carriageReturn && initialTail
    ? '\r'
    : ''}${cleaned}`.split('\n')
  for (const part of parts.slice(0, -1))
    lines.push({ text: part.split('\r').filter(Boolean).at(-1) ?? '', stream: event.stream })
  return {
    ...hook,
    label: event.label,
    active: true,
    lines: lines.slice(-maxStoredHookLines),
    tail: parts.at(-1)?.split('\r').filter(Boolean).at(-1) ?? '',
    tailStream: event.stream,
    carriageReturn: cleaned.endsWith('\r'),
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

export function updateProgress(previous: ProgressState, event: ProgressEvent): ProgressState {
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
