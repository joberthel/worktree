import type { ConfirmationRequest } from '../operations/confirmation.js'
import React from 'react'

interface PendingConfirmation { resolve: (answer: boolean) => void }

export function useConfirmation() {
  const [prompt, setPrompt] = React.useState<ConfirmationRequest>()
  const pendingRef = React.useRef<PendingConfirmation | undefined>(undefined)

  const confirm = React.useCallback(async (request: ConfirmationRequest) => new Promise<boolean>((resolve) => {
    pendingRef.current = { resolve }
    setPrompt(request)
  }), [])

  const respond = React.useCallback((answer: boolean) => {
    pendingRef.current?.resolve(answer)
    pendingRef.current = undefined
    setPrompt(undefined)
  }, [])

  return { confirm, prompt, respond }
}
