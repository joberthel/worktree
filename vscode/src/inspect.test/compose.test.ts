import type { FakeInputBox } from '../../test/vscode.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { inspect, login, run } from '../../test/inspect.js'
import { info } from '../../test/tree.js'
import { fake, resetFake } from '../../test/vscode.js'

/** Runs Run Compose Command on feature/login and types `text` into the input box. */
async function compose(context: ReturnType<typeof inspect>, text: string | undefined) {
  fake.input = () => text
  await run('wt.runComposeCommand', login)
  return context.terminals.run.mock.calls.at(-1)?.[0]
}

beforeEach(() => {
  resetFake()
})

describe('run compose command', () => {
  it('asks for the arguments of docker compose and runs them with wt docker in a terminal', async () => {
    const context = inspect(info())
    const command = await compose(context, 'exec app bin/console cache:clear')
    expect(fake.inputBoxes).toEqual([
      {
        title: 'Run Compose Command: feature/login',
        prompt: 'Arguments for docker compose, such as logs -f app. Quote arguments that contain spaces, or put a backslash before a character. Nothing else is interpreted, such as $ or |.',
        placeHolder: 'ps',
        value: '',
        validateInput: expect.any(Function),
      },
    ])
    expect(command).toEqual({
      repository: login.repository,
      args: [
        'docker',
        'feature/login',
        '--',
        'exec',
        'app',
        'bin/console',
        'cache:clear',
      ],
      name: 'Compose: exec app bin/console cache:clear (feature/login)',
      icon: 'terminal',
      focus: true,
      shell: false,
    })
    expect(context.info).not.toHaveBeenCalled()
  })

  it('passes a quoted argument on as one, and leaves $ and | to the program in the container', async () => {
    const command = await compose(inspect(info()), 'exec app sh -c "echo $HOME | wc -c"')
    expect(command?.args).toEqual([
      'docker',
      'feature/login',
      '--',
      'exec',
      'app',
      'sh',
      '-c',
      'echo $HOME | wc -c',
    ])
  })

  it('leaves out docker compose, which wt adds itself', async () => {
    const context = inspect(info())
    expect((await compose(context, 'docker compose ps'))?.args).toEqual(['docker', 'feature/login', '--', 'ps'])
    expect((await compose(context, 'docker-compose logs app'))?.args).toEqual([
      'docker',
      'feature/login',
      '--',
      'logs',
      'app',
    ])
  })

  it('asks to close a quote while the user types', async () => {
    await compose(inspect(info()), undefined)
    const [{ validateInput }] = fake.inputBoxes as Array<Required<FakeInputBox>>
    expect(validateInput('exec app sh -c "echo hi')).toBe('Close the double quote.')
    expect(validateInput('ps')).toBeUndefined()
    expect(validateInput('')).toBeUndefined()
  })

  it('offers the last arguments again', async () => {
    const context = inspect(info())
    await compose(context, 'logs -f app')
    await compose(context, undefined)
    expect(fake.inputBoxes.map(({ value }) => value)).toEqual(['', 'logs -f app'])
  })

  it('runs nothing when the box is closed, empty, or holds only docker compose', async () => {
    const context = inspect(info())
    for (const text of [
      undefined,
      '',
      '   ',
      'docker compose',
      'exec "app',
    ])
      await compose(context, text)
    expect(context.terminals.run).not.toHaveBeenCalled()
    expect(fake.inputBoxes.map(({ value }) => value)).toEqual(['', '', '', '', ''])
  })

  it('acts on the environment of this window when it runs from the Command Palette', async () => {
    const context = inspect(info())
    fake.input = () => 'ps'
    await run('wt.runComposeCommand')
    expect(fake.inputBoxes).toEqual([])
    context.current.mockReturnValue(login)
    await run('wt.runComposeCommand')
    expect(context.terminals.run).toHaveBeenCalledWith(expect.objectContaining({
      args: ['docker', 'feature/login', '--', 'ps'],
    }))
  })
})
