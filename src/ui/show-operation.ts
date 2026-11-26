import type { ConfirmationHandler } from '../operations/confirmation.js'
import type { ProgressReporter } from '../operations/progress.js'
import process from 'node:process'
import { render } from 'ink'
import { createElement } from 'react'
import { OperationView } from './operation-view.js'

export async function showOperation<T>(
  label: string,
  operation: (report: ProgressReporter, confirm?: ConfirmationHandler) => Promise<T>,
  interrupt: () => void,
): Promise<T> {
  if (!process.stderr.isTTY || !process.stdin.isTTY || !process.stdout.isTTY) {
    return operation((event) => {
      if (event.status === 'log')
        process.stderr.write(event.text)
      else if (event.status === 'started')
        process.stderr.write(`${event.label}\n`)
    })
  }
  let instance: ReturnType<typeof render> | undefined
  try {
    return await new Promise<T>((resolve, reject) => {
      instance = render(
        createElement(OperationView, {
          label,
          interrupt,
          start: (report, confirm) => { void operation(report, confirm).then(resolve, reject) },
        }),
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
    if (instance) {
      await instance.waitUntilRenderFlush()
      instance.unmount()
    }
  }
}
