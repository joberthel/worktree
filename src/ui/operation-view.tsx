import type { ConfirmationHandler, ConfirmationRequest } from '../operations/confirmation.js'
import type { ProgressReporter } from '../operations/progress.js'
import { useInput, useStdin } from 'ink'
import React from 'react'
import { ConfirmationPrompt } from './confirmation-prompt.js'
import { ProgressView } from './progress.js'
import { useProgress } from './use-progress.js'

export function OperationView({ label, start, interrupt, finished = false }: {
  label: string
  start: (report: ProgressReporter, confirm: ConfirmationHandler) => void
  interrupt: () => void
  /** The operation has ended: draw no spinner. */
  finished?: boolean
}) {
  const { isRawModeSupported } = useStdin()
  const { progress, report } = useProgress()
  const [prompt, setPrompt] = React.useState<{ request: ConfirmationRequest, respond: (answer: boolean) => void }>()
  const startedRef = React.useRef(false)
  useInput((input, key) => {
    if (key.ctrl && input === 'c')
      interrupt()
  }, { isActive: isRawModeSupported })
  React.useEffect(() => {
    if (startedRef.current)
      return
    startedRef.current = true
    start(report, async request => new Promise((resolve) => {
      setPrompt({
        request,
        respond: (answer) => {
          setPrompt(undefined)
          resolve(answer)
        },
      })
    }))
  }, [start, report])
  return prompt
    ? <ConfirmationPrompt request={prompt.request} onConfirm={() => prompt.respond(true)} onCancel={() => prompt.respond(false)} />
    : <ProgressView progress={progress} fallback={label} finished={finished} />
}
