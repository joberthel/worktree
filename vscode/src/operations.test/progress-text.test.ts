import { beforeEach, describe, expect, it } from 'vitest'
import { setup, stop } from '../../test/runner.js'
import { fake, resetFake } from '../../test/vscode.js'
import { progressText, stepLength } from '../operations.js'

beforeEach(() => {
  resetFake()
})

describe('progressText', () => {
  it.each([
    ['docker pull', 'a1b2c3: Downloading [=====>      ] 12.3MB/45.6MB', 'a1b2c3: Downloading 12.3MB/45.6MB'],
    ['npm', '[##########........] / reify:lodash: timing', '/ reify:lodash: timing'],
    ['pip and rich', '━━━━━━━━━━╸━━━━━━━━━ 45.2/100.0 MB 8.1 MB/s eta 0:00:09', '45.2/100.0 MB 8.1 MB/s eta 0:00:09'],
    ['composer', ' 45/120 [==========>-----------]  37%', '45/120 37%'],
    ['a bar in pipes', 'Extracting |████░░░░| 50%', 'Extracting 50%'],
    ['a bar of line drawing in brackets', 'Copying volume [━━━━╸━━━] 4/8', 'Copying volume 4/8'],
    ['a bar only', '[==========>-----------]', ''],
  ])('removes the bar that %s draws, and keeps the numbers', (_tool, line, text) => {
    expect(progressText(line)).toBe(text)
  })

  it.each([
    'Running setup hook: npm ci',
    ' Container wt-1a2b3c-feature--login-app-1  Started',
    'Copying [db] to [db-copy] -- 2 of 3',
    'Waiting for ==> ready',
    'Resolving dependencies [...] and [---]',
  ])('leaves a line without a bar as it is: %s', (line) => {
    expect(progressText(line)).toBe(line)
  })
})

describe('progress notification', () => {
  it('shows the last line without its bar, keeps the last message for a line that was only a bar, and writes every line as it is to the output', async () => {
    const { operations, processes, log } = setup()
    const running = operations.run(stop())
    processes[0].progress('Pulling images\n')
    processes[0].progress('a1b2c3: Downloading [=====>      ] 12.3MB/45.6MB\n')
    processes[0].progress('[==========>-----------]\n')
    processes[0].progress('━━━━━━━━━━╸━━━━━━━━━ 45.2/100.0 MB 8.1 MB/s eta 0:00:09\n')
    processes[0].exit(1, '')
    await expect(running).resolves.toMatchObject({
      status: 'failed',
      error: { message: '━━━━━━━━━━╸━━━━━━━━━ 45.2/100.0 MB 8.1 MB/s eta 0:00:09' },
    })
    expect(fake.progress[0].messages).toEqual([
      'Pulling images',
      'a1b2c3: Downloading 12.3MB/45.6MB',
      '45.2/100.0 MB 8.1 MB/s eta 0:00:09',
    ])
    expect(log.lines.slice(1, 5)).toEqual([
      'info Pulling images',
      'info a1b2c3: Downloading [=====>      ] 12.3MB/45.6MB',
      'info [==========>-----------]',
      'info ━━━━━━━━━━╸━━━━━━━━━ 45.2/100.0 MB 8.1 MB/s eta 0:00:09',
    ])
  })

  it('shows a line as plain text, cut short', async () => {
    const { operations, processes } = setup()
    const running = operations.run(stop())
    processes[0].progress('Running setup hook: echo $(pwd) [docs](command:workbench.action.quit)\n')
    processes[0].progress(`Running setup hook: ${'x'.repeat(stepLength)}\n`)
    processes[0].exit(0, '')
    await running
    expect(fake.progress[0].messages).toEqual([
      'Running setup hook: echo $​(pwd) [docs] (command:workbench.action.quit)',
      `Running setup hook: ${'x'.repeat(stepLength - 21)}…`,
    ])
  })
})
