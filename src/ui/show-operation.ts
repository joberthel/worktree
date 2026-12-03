import type { Instance } from 'ink'
import type { ConfirmationHandler } from '../operations/confirmation.js'
import type { ProgressReporter } from '../operations/progress.js'
import process from 'node:process'
import { withProgress } from '../operations/progress.js'
import { isHookLabel } from './progress-state.js'

/**
 * Runs `operation` and shows its progress on stderr, in a terminal UI when
 * there is a terminal. Notes reported during the operation are shown too.
 */
export async function showOperation<T>(
  label: string,
  operation: (report: ProgressReporter, confirm?: ConfirmationHandler) => Promise<T>,
  interrupt: () => void,
): Promise<T> {
  if (!process.stderr.isTTY || !process.stdin.isTTY || !process.stdout.isTTY) {
    const report: ProgressReporter = (event) => {
      if (event.status === 'log')
        process.stderr.write(event.text)
      else if (event.status === 'started')
        process.stderr.write(`${event.label}\n`)
    }
    return withProgress(report, async () => operation(report))
  }
  // Ink takes ~200 ms to load, so only load it when a terminal UI is drawn.
  const [{ render }, { createElement }, { OperationView }] = await Promise.all([
    import('ink'),
    import('react'),
    import('./operation-view.js'),
  ])
  let instance: Instance | undefined
  let props: Parameters<typeof OperationView>[0] | undefined
  // Hook output stays on screen after the operation; everything else is erased.
  let showsHookOutput = false
  try {
    return await new Promise<T>((resolve, reject) => {
      props = {
        label,
        interrupt,
        start: (report, confirm) => {
          const track: ProgressReporter = (event) => {
            showsHookOutput ||= event.status === 'log' || isHookLabel(event.label)
            report(event)
          }
          void withProgress(track, async () => operation(track, confirm)).then(resolve, reject)
        },
      }
      instance = render(
        createElement(OperationView, props),
        {
          stdout: process.stderr,
          stdin: process.stdin,
          stderr: process.stderr,
          exitOnCtrlC: false,
          patchConsole: false,
        },
      )
      void instance.waitUntilExit().catch(reject)
    })
  }
  finally {
    if (instance && props) {
      // Draw a last frame without the spinner. Finished steps stay on screen.
      // Without hook output that frame is empty, so erase it to leave no blank line.
      instance.rerender(createElement(OperationView, { ...props, finished: true }))
      await instance.waitUntilRenderFlush()
      if (!showsHookOutput)
        instance.clear()
      instance.unmount()
    }
  }
}
