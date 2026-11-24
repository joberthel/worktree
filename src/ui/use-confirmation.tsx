import process from 'node:process'
import { useInput } from 'ink'
import React from 'react'

interface PendingConfirmation { resolve: (answer: boolean) => void }

export function useConfirmation() {
  const [prompt, setPrompt] = React.useState<string>()
  const pendingRef = React.useRef<PendingConfirmation | undefined>(undefined)

  useInput((input, key) => {
    if (pendingRef.current === undefined)
      return
    if (input.toLowerCase() === 'y') {
      pendingRef.current.resolve(true)
      pendingRef.current = undefined
      setPrompt(undefined)
    }
    else if (input.toLowerCase() === 'n' || key.escape || key.return) {
      pendingRef.current.resolve(false)
      pendingRef.current = undefined
      setPrompt(undefined)
    }
  }, {
    isActive: Boolean(process.stdin.isTTY),
  })

  const confirm = React.useCallback(async (summary: string) => new Promise<boolean>((resolve) => {
    pendingRef.current = { resolve }
    setPrompt(`${summary} [y/N]`)
  }), [])

  return { confirm, prompt }
}
