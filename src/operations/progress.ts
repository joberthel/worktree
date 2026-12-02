import { checkInterrupted } from './process.js'

export type ProgressEvent = {
  label: string
  status: 'started' | 'completed' | 'failed'
} | {
  label: string
  status: 'log'
  text: string
  stream: 'stdout' | 'stderr'
}

export type ProgressReporter = (event: ProgressEvent) => void

export async function runStep<T>(progress: ProgressReporter | undefined, label: string, operation: () => Promise<T>): Promise<T> {
  checkInterrupted()
  progress?.({ label, status: 'started' })
  try {
    const result = await operation()
    checkInterrupted()
    progress?.({ label, status: 'completed' })
    return result
  }
  catch (error) {
    progress?.({ label, status: 'failed' })
    throw error
  }
}

export function hookLabel(name: `${'worktree' | 'source'}.${'before_create' | 'after_create'}`, hook: { script: string } | string, scope?: string) {
  const detail = typeof hook === 'string'
    ? hook
    : 'inline script'
  return `Running ${scope === undefined
    ? ''
    : `${scope} `}${name} hook (${detail})`
}

/** Label of a step that clones volumes, with whether the source containers can write meanwhile. */
export function cloneLabel(step: string, pauseSource: boolean) {
  return `${step} (${pauseSource
    ? 'source containers paused'
    : 'live writes may cause inconsistent data'})`
}

export function outputReporter(progress: ProgressReporter | undefined, label: string) {
  if (progress === undefined)
    return undefined
  return (text: string, stream: 'stdout' | 'stderr') => progress({ label, status: 'log', text, stream })
}
