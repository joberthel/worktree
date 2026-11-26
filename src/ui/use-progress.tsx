import type { ProgressEvent, ProgressReporter } from '../operations/progress.js'
import type { ProgressState } from './progress-state.js'

import React from 'react'
import { emptyHook, updateProgress } from './progress-state.js'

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
