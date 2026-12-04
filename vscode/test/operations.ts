/*
 * A stand-in for the operations this window runs, for tests of the views
 * that show them.
 */

import type { Repository } from '../src/repositories.js'
import { EventEmitter } from './vscode.js'

/** Operations by environment name, which a test starts and ends with `set`. */
export function fakeOperations() {
  const changed = new EventEmitter<undefined>()
  const activities = new Map<string, string>()
  return {
    activity: (_repository: Repository, name: string) => activities.get(name),
    onDidChange: changed.event,
    /** Sets what this window is doing to an environment, or clears it, and tells the listeners. */
    set(name: string, activity?: string) {
      if (activity === undefined)
        activities.delete(name)
      else
        activities.set(name, activity)
      changed.fire(undefined)
    },
  }
}
