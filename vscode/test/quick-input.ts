/*
 * The input boxes and quick picks of the fake `vscode` module, which a test
 * drives like the user.
 */

import { EventEmitter } from './events.js'

/** A button of a quick input, such as `QuickInputButtons.Back`. */
export interface FakeQuickInputButton {
  iconPath: unknown
  tooltip?: string
}

export const QuickInputButtons = {
  Back: { iconPath: 'back', tooltip: 'Back' } as FakeQuickInputButton,
}

export enum QuickPickItemKind {
  Separator = -1,
  Default = 0,
}

/** An item of a quick pick of `window.createQuickPick`. */
export interface FakeQuickPickItem {
  label: string
  kind?: QuickPickItemKind
  description?: string
  detail?: string
  buttons?: readonly FakeQuickInputButton[]
}

/**
 * An input box of `window.createInputBox` or a quick pick of
 * `window.createQuickPick`. A test drives it like the user through
 * `fake.quickInput` of the fake `vscode` module, which gets it once it is
 * shown.
 */
export class FakeQuickInput {
  title?: string
  step?: number
  totalSteps?: number
  value = ''
  placeholder?: string
  prompt?: string
  validationMessage?: string
  busy = false
  enabled = true
  ignoreFocusOut = false
  buttons: readonly FakeQuickInputButton[] = []
  activeItems: readonly FakeQuickPickItem[] = []
  selectedItems: readonly FakeQuickPickItem[] = []
  matchOnDescription = false
  matchOnDetail = false
  visible = false
  disposed = false
  private readonly accepted = new EventEmitter<void>()
  private readonly hidden = new EventEmitter<void>()
  private readonly changedValue = new EventEmitter<string>()
  private readonly triggered = new EventEmitter<FakeQuickInputButton>()
  private readonly triggeredItem = new EventEmitter<{ item: FakeQuickPickItem, button: FakeQuickInputButton }>()
  readonly onDidAccept = this.accepted.event
  readonly onDidHide = this.hidden.event
  readonly onDidChangeValue = this.changedValue.event
  readonly onDidTriggerButton = this.triggered.event
  readonly onDidTriggerItemButton = this.triggeredItem.event

  private shownItems: readonly FakeQuickPickItem[] = []

  get items() {
    return this.shownItems
  }

  /** Like VS Code, setting the items makes the best match of the value active. */
  set items(items: readonly FakeQuickPickItem[]) {
    this.shownItems = items
    this.activateBestMatch()
  }

  /** `shown` tells the fake `vscode` module that the input is shown. */
  constructor(readonly kind: 'inputBox' | 'quickPick', private readonly shown: (input: FakeQuickInput) => void) {}

  show() {
    this.visible = true
    this.shown(this)
  }

  hide() {
    if (!this.visible)
      return
    this.visible = false
    this.hidden.fire(undefined)
  }

  dispose() {
    this.hide()
    this.disposed = true
  }

  /** Types `value`, replacing what the input had. */
  type(value: string) {
    this.value = value
    this.activateBestMatch()
    this.changedValue.fire(value)
  }

  /** Presses Enter, which picks the active item of a quick pick when none is selected. */
  accept() {
    if (this.selectedItems.length === 0)
      this.selectedItems = this.activeItems.slice(0, 1)
    this.accepted.fire(undefined)
  }

  /** Picks the item with this label and presses Enter. */
  choose(label: string) {
    const item = this.items.find(candidate => candidate.label === label)
    if (item === undefined)
      throw new Error(`No item ${label} in ${this.items.map(candidate => candidate.label).join(', ')}`)
    this.activeItems = [item]
    this.selectedItems = [item]
    this.accept()
  }

  /**
   * Makes the item active that VS Code would: one whose label is the value,
   * or else the first one whose label has the characters of the value in
   * their order, as VS Code's fuzzy filter matches them. Icons do not count.
   */
  private activateBestMatch() {
    const value = this.value.trim().toLowerCase()
    const labelOf = (item: FakeQuickPickItem) => item.label.replace(/\$\([\w-]+\)\s*/g, '').toLowerCase()
    const matches = (item: FakeQuickPickItem) => {
      let index = 0
      for (const character of labelOf(item)) {
        if (character === value[index])
          index++
      }
      return index === value.length
    }
    const candidates = this.shownItems.filter(item => item.kind !== QuickPickItemKind.Separator && matches(item))
    const best = candidates.find(item => labelOf(item) === value) ?? candidates.at(0)
    this.activeItems = best === undefined
      ? []
      : [best]
  }

  /** Clicks a button, such as Back. */
  trigger(button: FakeQuickInputButton) {
    this.triggered.fire(button)
  }

  /** Clicks the first button of the item with this label. */
  triggerItem(label: string) {
    const item = this.items.find(candidate => candidate.label === label)
    if (item?.buttons?.[0] === undefined)
      throw new Error(`No item ${label} with a button`)
    this.triggeredItem.fire({ item, button: item.buttons[0] })
  }
}
