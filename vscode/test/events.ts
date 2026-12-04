/** An event emitter like the one of the `vscode` module, for the fakes of the tests. */

export type Listener<T> = (value: T) => unknown

export class EventEmitter<T> {
  private readonly listeners = new Set<Listener<T>>()

  readonly event = (listener: Listener<T>) => {
    this.listeners.add(listener)
    return {
      dispose: () => this.listeners.delete(listener),
    }
  }

  fire(value: T) {
    for (const listener of [...this.listeners])
      listener(value)
  }

  dispose() {
    this.listeners.clear()
  }
}
