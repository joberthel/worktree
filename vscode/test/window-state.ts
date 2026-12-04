/*
 * The state of the window, as `window.state` and
 * `window.onDidChangeWindowState` report it.
 */

import { EventEmitter } from './events.js'

/** The state of the window. */
export interface FakeWindowStateValue {
  focused: boolean
  active: boolean
}

/**
 * Fires `onDidChangeWindowState`. Like VS Code, `window.state` has the new
 * state when the listeners run. A window starts focused. A test may leave
 * out `active`, which then follows `focused`.
 */
export class FakeWindowState extends EventEmitter<{ focused: boolean, active?: boolean }> {
  state: FakeWindowStateValue = { focused: true, active: true }

  override fire({ focused, active = focused }: { focused: boolean, active?: boolean }) {
    this.state = { focused, active }
    super.fire(this.state)
  }
}
