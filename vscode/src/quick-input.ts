import * as vscode from 'vscode'

/*
 * The steps of a multi-step input, such as Create Environment: an input box
 * or a quick pick with a title, a step number and a Back button. Each step
 * resolves with what the user entered, with `back` for the Back button, or
 * with undefined when the user closed it.
 */

/** What a step resolves with when the user clicks Back. */
export const back = Symbol('back')

/** What a step resolves with: the input, `back`, or undefined when the user closed it. */
export type StepResult<T> = T | typeof back | undefined

/** The title of a step, its number, and whether it can go back. */
export interface Step {
  title: string
  /** The number of the step and how many there are, or undefined for a step that only refines the one before it. */
  step?: [number, number]
  /** Whether the step offers Back. */
  back: boolean
}

/** Sets up the title and the buttons of a step, and resolves it when the user goes back or closes it. */
function prepare(input: vscode.QuickInput & { buttons: readonly vscode.QuickInputButton[], onDidTriggerButton: vscode.Event<vscode.QuickInputButton> }, step: Step, done: (result: typeof back | undefined) => void) {
  input.title = step.title
  input.step = step.step?.[0]
  input.totalSteps = step.step?.[1]
  input.ignoreFocusOut = true
  input.buttons = step.back
    ? [vscode.QuickInputButtons.Back]
    : []
  return [
    input.onDidTriggerButton((button) => {
      if (button === vscode.QuickInputButtons.Back)
        done(back)
    }),
    input.onDidHide(() => done(undefined)),
  ]
}

/** Runs one step: shows the input, and disposes of it once `start` resolves its promise. */
async function runStep<I extends vscode.QuickInput, T>(input: I, start: (resolve: (result: StepResult<T>) => void) => vscode.Disposable[]) {
  let subscriptions: vscode.Disposable[] = []
  try {
    return await new Promise<StepResult<T>>((resolve) => {
      let settled = false
      const settle = (result: StepResult<T>) => {
        if (!settled) {
          settled = true
          resolve(result)
        }
      }
      subscriptions = start(settle)
      input.show()
    })
  }
  finally {
    for (const subscription of subscriptions)
      subscription.dispose()
    input.dispose()
  }
}

/** What an input box asks for. */
export interface InputStep extends Step {
  value: string
  prompt: string
  placeholder?: string
  /** The message that the value is not valid, or undefined when it is. An empty value is never accepted. */
  validate: (value: string) => string | undefined
  /** Gets each value as it is typed, so a step can keep it when the user goes back. */
  changed?: (value: string) => void
}

/** Asks for a text. Enter only accepts a value that is valid. */
export async function askText(step: InputStep): Promise<StepResult<string>> {
  const input = vscode.window.createInputBox()
  input.value = step.value
  input.prompt = step.prompt
  input.placeholder = step.placeholder
  const validate = (value: string) => {
    step.changed?.(value)
    input.validationMessage = value === ''
      ? undefined
      : step.validate(value)
  }
  input.validationMessage = step.value === ''
    ? undefined
    : step.validate(step.value)
  return runStep<vscode.InputBox, string>(input, resolve => [
    ...prepare(input, step, resolve),
    input.onDidChangeValue(validate),
    input.onDidAccept(() => {
      const value = input.value
      if (value !== '' && step.validate(value) === undefined)
        resolve(value)
    }),
  ])
}

/**
 * Whether `text` has the characters of `value` in their order, regardless
 * of case, as the fuzzy filter of a quick pick matches a label.
 */
export function fuzzyMatches(text: string, value: string) {
  const wanted = value.toLowerCase()
  let index = 0
  for (const character of text.toLowerCase()) {
    if (character === wanted[index])
      index++
  }
  return index === wanted.length
}

/** What a quick pick offers. */
export interface PickStep<T extends vscode.QuickPickItem> extends Step {
  placeholder: string
  /** The items, or a promise of them, while which the pick shows that it is busy. */
  items: readonly T[] | Promise<readonly T[]>
  /** The item that is active first. */
  active?: T
  /**
   * The item for what the user typed, such as a ref, or undefined when a
   * listed item matches it. It comes after the listed items.
   */
  typed?: (value: string, listed: readonly T[]) => T | undefined
}

/** Asks to pick an item, or to type one when the step allows it. */
export async function askPick<T extends vscode.QuickPickItem>(step: PickStep<T>): Promise<StepResult<T>> {
  const input = vscode.window.createQuickPick<T>()
  input.placeholder = step.placeholder
  input.matchOnDescription = true
  input.matchOnDetail = true
  let listed: readonly T[] = []
  const update = () => {
    const value = input.value.trim()
    const typed = value === ''
      ? undefined
      : step.typed?.(value, listed)
    const extra = typed === undefined
      ? []
      : [typed]
    input.items = [
      ...listed,
      ...extra,
    ]
  }
  const load = async () => {
    input.busy = true
    listed = await step.items
    input.busy = false
    update()
    if (step.active !== undefined)
      input.activeItems = [step.active]
  }
  return runStep<vscode.QuickPick<T>, T>(input, (resolve) => {
    void load().catch(() => resolve(undefined))
    return [
      ...prepare(input, step, resolve),
      input.onDidChangeValue(update),
      input.onDidAccept(() => {
        const [item] = input.selectedItems
        if (item !== undefined)
          resolve(item)
      }),
    ]
  })
}
