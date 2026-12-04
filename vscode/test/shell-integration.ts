/*
 * Shell integration of the terminals of the window, as
 * `window.onDidStartTerminalShellExecution` and
 * `window.onDidEndTerminalShellExecution` report it.
 */

import { EventEmitter } from './events.js'

export enum TerminalShellExecutionCommandLineConfidence {
  Low = 0,
  Medium = 1,
  High = 2,
}

/** A command that a shell with shell integration runs. */
export class FakeShellExecution {
  readonly commandLine: { value: string, isTrusted: boolean, confidence: TerminalShellExecutionCommandLineConfidence }

  constructor(value: string, confidence: TerminalShellExecutionCommandLineConfidence, readonly cwd: { scheme: string, fsPath: string } | undefined) {
    this.commandLine = { value, isTrusted: confidence === TerminalShellExecutionCommandLineConfidence.High, confidence }
  }

  async* read(): AsyncIterable<string> {}
}

interface ExecutionEvent {
  terminal: object
  shellIntegration: object
  execution: FakeShellExecution
}

/** The terminals of the window that have shell integration. */
export class FakeShellIntegration {
  readonly started = new EventEmitter<ExecutionEvent>()
  readonly ended = new EventEmitter<ExecutionEvent & { exitCode: number | undefined }>()

  /**
   * Runs a command line in a folder, or in an unknown one, in a terminal,
   * like a shell would: the start fires now, and the function it returns
   * fires the end.
   */
  run(value: string, cwd?: string, confidence = TerminalShellExecutionCommandLineConfidence.High, terminal: object = {}) {
    const event = {
      terminal,
      shellIntegration: {},
      execution: new FakeShellExecution(value, confidence, cwd === undefined
        ? undefined
        : { scheme: 'file', fsPath: cwd }),
    }
    this.started.fire(event)
    return (exitCode: number | undefined = 0) => this.ended.fire({ ...event, exitCode })
  }
}
