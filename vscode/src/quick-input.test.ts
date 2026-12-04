import type { FakeQuickInput } from '../test/vscode.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { fake, QuickInputButtons, resetFake } from '../test/vscode.js'
import { askPick, askText, back, fuzzyMatches } from './quick-input.js'

beforeEach(() => {
  resetFake()
})

/** Answers each shown input in turn with the next action. */
function script(...actions: Array<(input: FakeQuickInput) => unknown>) {
  fake.quickInput = (input) => {
    const action = actions.shift()
    void action?.(input)
  }
}

describe('askText', () => {
  const step = {
    title: 'Create Environment',
    step: [1, 2] as [number, number],
    back: false,
    value: '',
    prompt: 'Worktree name',
    placeholder: 'Name',
    validate: (value: string) => value.includes(' ')
      ? 'No spaces.'
      : undefined,
  }

  it('shows the step, validates while typing, and accepts only a valid, non-empty value', async () => {
    script((input) => {
      expect(input).toMatchObject({
        kind: 'inputBox',
        title: 'Create Environment',
        step: 1,
        totalSteps: 2,
        prompt: 'Worktree name',
        placeholder: 'Name',
        ignoreFocusOut: true,
        buttons: [],
        validationMessage: undefined,
      })
      input.accept()
      input.type('a b')
      expect(input.validationMessage).toBe('No spaces.')
      input.accept()
      input.type('')
      expect(input.validationMessage).toBeUndefined()
      input.type('feature/login')
      expect(input.validationMessage).toBeUndefined()
      input.accept()
    })
    await expect(askText(step)).resolves.toBe('feature/login')
    expect(fake.quickInputs[0].disposed).toBe(true)
  })

  it('starts with the value and its validation, passes on what is typed, and goes back or closes', async () => {
    const typed: string[] = []
    script((input) => {
      expect(input.value).toBe('a b')
      expect(input.validationMessage).toBe('No spaces.')
      expect(input.buttons).toEqual([QuickInputButtons.Back])
      input.type('a')
      input.trigger({ iconPath: 'other' })
      input.trigger(QuickInputButtons.Back)
      input.trigger(QuickInputButtons.Back)
    }, input => input.hide())
    await expect(askText({
      ...step,
      value: 'a b',
      back: true,
      changed: value => typed.push(value),
    })).resolves.toBe(back)
    expect(typed).toEqual(['a'])
    await expect(askText(step)).resolves.toBeUndefined()
  })
})

describe('fuzzyMatches', () => {
  it('matches the characters of the value in their order, regardless of case', () => {
    expect(fuzzyMatches('release/2.0', 'rel')).toBe(true)
    expect(fuzzyMatches('release/2.0', 'RLS2')).toBe(true)
    expect(fuzzyMatches('release/2.0', '')).toBe(true)
    expect(fuzzyMatches('release/2.0', 'a1b2')).toBe(false)
  })
})

describe('askPick', () => {
  const items = [
    { label: 'main' },
    { label: 'develop' },
  ]

  it('shows the items once they arrive, with the active one, and resolves with the picked item', async () => {
    let arrive: (value: typeof items) => void = () => {}
    script((input) => {
      expect(input).toMatchObject({
        kind: 'quickPick',
        busy: true,
        placeholder: 'Ref',
        matchOnDescription: true,
        matchOnDetail: true,
        step: undefined,
        totalSteps: undefined,
      })
      input.accept()
      arrive(items)
    })
    const picked = askPick({
      title: 'Create Environment',
      back: true,
      placeholder: 'Ref',
      items: new Promise<typeof items>((resolve) => {
        arrive = resolve
      }),
      active: items[1],
    })
    await expect.poll(() => fake.quickInputs[0]?.busy).toBe(false)
    const [input] = fake.quickInputs
    expect(input.items).toEqual(items)
    expect(input.activeItems).toEqual([items[1]])
    input.choose('develop')
    await expect(picked).resolves.toBe(items[1])
  })

  it('offers what the user types as an item when the step allows it', async () => {
    script(async (input) => {
      await expect.poll(() => input.items.length).toBe(2)
      input.type('  ')
      expect(input.items).toEqual(items)
      input.type('main')
      expect(input.items).toEqual(items)
      input.type('v1.0')
      expect(input.items).toEqual([
        ...items,
        { label: 'v1.0', description: 'typed' },
      ])
      input.choose('v1.0')
    })
    await expect(askPick({
      title: 'Create Environment',
      back: false,
      placeholder: 'Ref',
      items,
      typed: (value, listed) => listed.some(({ label }) => label === value)
        ? undefined
        : { label: value, description: 'typed' },
    })).resolves.toEqual({ label: 'v1.0', description: 'typed' })
  })

  it('closes when the items cannot be listed', async () => {
    await expect(askPick({
      title: 'Create Environment',
      back: false,
      placeholder: 'Ref',
      items: Promise.reject(new Error('git failed')),
    })).resolves.toBeUndefined()
    expect(fake.quickInputs[0].disposed).toBe(true)
  })
})
