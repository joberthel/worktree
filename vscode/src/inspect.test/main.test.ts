import type { FakeQuickPick } from '../../test/vscode.js'
import type { MainNode, ServiceNode } from '../tree.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { inspect, run } from '../../test/inspect.js'
import { container, info, mainCheckout, repository } from '../../test/tree.js'
import { fake, resetFake } from '../../test/vscode.js'
import { logLines, shellScript } from '../inspect.js'

/** The main checkout of the shop, whose project runs in the host checkout, with app and database. */
const main: MainNode = {
  kind: 'main',
  repository: repository('shop'),
  main: mainCheckout({
    projectDirectory: '/code/host',
    containers: [
      container({ name: 'shop-app-1' }),
      container({
        name: 'shop-database-1',
        service: 'database',
        status: 'Up 3 days',
        urls: [],
      }),
    ],
  }),
}

/** Where every command for the main checkout runs: docker compose with its project, in its project directory. */
const compose = {
  repository: main.repository,
  program: 'docker',
  cwd: '/code/host',
}

beforeEach(() => {
  resetFake()
})

describe('the inspect commands of the main checkout', () => {
  it('follow the logs of a service of its project, with the services that wt info --main reported', async () => {
    const context = inspect(info())
    fake.pick = ({ items }: FakeQuickPick) => items[1]
    await run('wt.showLogs', main)
    expect(context.info).not.toHaveBeenCalled()
    expect(fake.quickPicks[0].options).toEqual({ title: 'Show Logs: main checkout of shop', placeHolder: 'Select a service' })
    expect(context.terminals.run.mock.calls[0][0]).toEqual({
      ...compose,
      args: [
        'compose',
        '-p',
        'shop',
        'logs',
        '--follow',
        '--tail',
        String(logLines),
        'app',
      ],
      name: 'Logs: app (main checkout of shop)',
      icon: 'output',
      focus: false,
      shell: false,
    })
  })

  it('say when the project has no containers', async () => {
    const context = inspect(info())
    await run('wt.showLogs', {
      ...main,
      main: mainCheckout({ containers: [] }),
    })
    expect(fake.messages).toEqual([
      { severity: 'information', message: 'main checkout of shop has no containers.', items: [] },
    ])
    expect(context.terminals.run).not.toHaveBeenCalled()
  })

  it('open a shell in a running service of its project, from the row or from a service row', async () => {
    const context = inspect(info())
    fake.pick = ({ items }: FakeQuickPick) => items[0]
    await run('wt.openShell', main)
    const service: ServiceNode = {
      kind: 'service',
      id: '/code/shop/.git:main::service::shop-database-1',
      environment: main,
      container: main.main.containers[1],
      label: 'database',
      target: { service: 'database' },
    }
    await run('wt.openServiceShell', service)
    await run('wt.showServiceLogs', service)
    expect(context.terminals.run.mock.calls.map(([command]) => command)).toEqual([
      {
        ...compose,
        args: [
          'compose',
          '-p',
          'shop',
          'exec',
          'app',
          'sh',
          '-c',
          shellScript,
        ],
        name: 'Shell: app (main checkout of shop)',
        icon: 'terminal',
        focus: true,
        shell: true,
      },
      expect.objectContaining({
        args: [
          'compose',
          '-p',
          'shop',
          'exec',
          'database',
          'sh',
          '-c',
          shellScript,
        ],
        name: 'Shell: database (main checkout of shop)',
      }),
      expect.objectContaining({
        args: [
          'compose',
          '-p',
          'shop',
          'logs',
          '--follow',
          '--tail',
          String(logLines),
          'database',
        ],
        name: 'Logs: database (main checkout of shop)',
      }),
    ])
  })

  it('run a Compose command with the project pinned, as it can create containers', async () => {
    const context = inspect(info())
    fake.input = () => 'up -d worker'
    await run('wt.runComposeCommand', main)
    expect(context.terminals.run.mock.calls[0][0]).toEqual({
      ...compose,
      args: [
        'compose',
        '--project-directory',
        '/code/host',
        '-p',
        'shop',
        '-f',
        '/code/shop/compose.yml',
        'up',
        '-d',
        'worker',
      ],
      name: 'Compose: up -d worker (main checkout of shop)',
      icon: 'terminal',
      focus: true,
      shell: false,
    })
  })

  it('run a Compose command in its project directory, without a project name before it has one', async () => {
    const context = inspect(info())
    fake.input = () => 'docker compose ps'
    await run('wt.runComposeCommand', {
      ...main,
      main: mainCheckout({ projectName: null, projectDirectory: '/code/host', containers: [] }),
    })
    expect(fake.inputBoxes[0].title).toBe('Run Compose Command: main checkout of shop')
    expect(context.terminals.run.mock.calls[0][0]).toEqual({
      ...compose,
      args: ['compose', 'ps'],
      name: 'Compose: ps (main checkout of shop)',
      icon: 'terminal',
      focus: true,
      shell: false,
    })
  })

  it('ask for an environment from the Command Palette, and act on nothing when none is picked', async () => {
    const context = inspect(info())
    await run('wt.showLogs')
    expect(context.choose).toHaveBeenCalledWith('wt.showLogs')
    expect(fake.quickPicks).toEqual([])
  })

  it('leave Show Details to the environments', async () => {
    const context = inspect(info())
    await run('wt.showDetails', main)
    expect(context.choose).not.toHaveBeenCalled()
    expect(context.documents.show).not.toHaveBeenCalled()
  })
})
