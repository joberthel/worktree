import { describe, expect, it } from 'vitest'
import { environment, mainCheckout, repository } from '../test/tree.js'
import { mainArguments, mainCheckoutOf, mainOperationName, mainRequest, mainTooltip, presentMain, projectArguments } from './main-checkout.js'
import { renderTooltip } from './markdown.js'

describe('presentMain', () => {
  it('labels the row with the branch and tells it from the environments, with the state in the icon', () => {
    expect(presentMain(mainCheckout(), false)).toEqual({
      label: 'main',
      description: 'main checkout',
      accessibilityLabel: 'main, running, main checkout',
      icon: { id: 'circle-filled', color: 'testing.iconPassed' },
      contextValue: 'main.running.path',
    })
  })

  it('says that this window has it open, and shows it as busy while this window runs an operation on it', () => {
    expect(presentMain(mainCheckout({ branch: null, dockerStatus: 'stopped' }), true, 'starting')).toEqual({
      label: 'detached HEAD',
      description: 'main checkout · this window',
      accessibilityLabel: 'detached HEAD, starting, main checkout, this window',
      icon: { id: 'loading~spin', color: 'charts.blue' },
      contextValue: 'main.busy.path.current.operating',
    })
  })

  it.each([
    ['running (1 exited)', 'main.running.path'],
    ['finished', 'main.finished.path'],
    ['missing', 'main.missing.path'],
    ['unknown', 'main.unknown.path'],
  ])('gives a project that is %s the context value %s', (dockerStatus, contextValue) => {
    expect(presentMain(mainCheckout({ dockerStatus }), false).contextValue).toBe(contextValue)
  })
})

describe('mainTooltip', () => {
  it('shows the state, the path, the project, its containers, and where new worktrees copy their volumes from', () => {
    expect(mainTooltip(mainCheckout())).toEqual({
      title: 'main · main checkout',
      sections: [
        [
          {
            label: 'State',
            values: [
              { text: 'running' },
            ],
          },
          {
            label: 'Path',
            values: [
              {
                text: '/code/shop',
                opens: 'folder',
                copy: { name: 'Path' },
              },
            ],
          },
          {
            label: 'Compose project',
            values: [
              {
                text: 'shop',
                copy: { name: 'Compose project' },
              },
            ],
          },
        ],
        [
          expect.objectContaining({ icon: 'circle-filled', label: 'app' }),
        ],
        [
          {
            separator: '',
            values: [
              { text: 'New worktrees copy their volumes from this project. Start runs ' },
              { text: 'docker compose up -d', code: true },
              { text: ' here.' },
            ],
          },
        ],
      ],
    })
  })

  it('shows the command as code', () => {
    expect(renderTooltip(mainTooltip(mainCheckout())).value).toContain('Start&nbsp;runs&nbsp;` docker compose up -d `&nbsp;here.')
  })

  it('says that there is no project yet, and the activity of this window as the state', () => {
    const [fields] = mainTooltip(mainCheckout({ projectName: null, dockerStatus: 'missing', containers: [] }), 'starting').sections
    expect(fields).toEqual([
      {
        label: 'State',
        values: [
          { text: 'starting' },
        ],
      },
      {
        label: 'Path',
        values: [
          {
            text: '/code/shop',
            opens: 'folder',
            copy: { name: 'Path' },
          },
        ],
      },
      {
        label: 'Compose project',
        values: [
          { text: 'none yet' },
        ],
      },
    ])
  })

  it('shows why wt found no project, instead of the project', () => {
    const error = 'Multiple Compose projects have containers in /code/shop: shop, shop-old.'
    const [fields] = mainTooltip(mainCheckout({
      projectName: null,
      dockerStatus: 'unknown',
      error,
      containers: [],
    })).sections
    expect(fields).toEqual([
      {
        label: 'State',
        values: [
          { text: 'unknown' },
        ],
      },
      {
        label: 'Error',
        values: [
          {
            text: error,
            copy: { name: 'Error' },
          },
        ],
      },
      {
        label: 'Path',
        values: [
          {
            text: '/code/shop',
            opens: 'folder',
            copy: { name: 'Path' },
          },
        ],
      },
    ])
  })

  it('shows the host checkout that the project of a nested repository runs in', () => {
    const { sections } = mainTooltip(mainCheckout({ path: '/code/shop/custom/plugins/SwagExample', projectDirectory: '/code/shop' }))
    expect(sections[0][2]).toEqual({
      label: 'Project directory',
      values: [
        {
          text: '/code/shop',
          opens: 'folder',
          copy: { name: 'Project directory' },
        },
      ],
    })
    expect(sections[2][0].values.at(-1)).toEqual({ text: ' in the project directory.' })
  })
})

describe('mainArguments', () => {
  it('starts the project with its project directory, name and Compose files, so that Compose starts the same project', () => {
    expect(mainArguments(mainCheckout({
      projectDirectory: '/code/host',
      configFiles: ['/code/shop/compose.yml', '/code/shop/compose.override.yml'],
    }), 'start')).toEqual([
      'compose',
      '--project-directory',
      '/code/host',
      '-p',
      'shop',
      '-f',
      '/code/shop/compose.yml',
      '-f',
      '/code/shop/compose.override.yml',
      'up',
      '-d',
    ])
  })

  it('creates the project with docker compose up -d when there is none yet', () => {
    expect(mainArguments(mainCheckout({ projectName: null, configFiles: [] }), 'start')).toEqual(['compose', 'up', '-d'])
  })

  it('stops and restarts the project by its name, and needs one', () => {
    expect(mainArguments(mainCheckout(), 'stop')).toEqual(['compose', '-p', 'shop', 'stop'])
    expect(mainArguments(mainCheckout(), 'restart')).toEqual(['compose', '-p', 'shop', 'restart'])
    expect(mainArguments(mainCheckout({ projectName: null }), 'stop')).toBeUndefined()
  })
})

describe('projectArguments', () => {
  it('names the project, or nothing without one', () => {
    expect(projectArguments(mainCheckout())).toEqual(['-p', 'shop'])
    expect(projectArguments(mainCheckout({ projectName: null }))).toEqual([])
  })
})

describe('mainOperationName', () => {
  it('is the same for a nested repository and its host, which share the project directory', () => {
    expect(mainOperationName(mainCheckout({ path: '/code/shop/custom/plugins/SwagExample' }))).toBe(mainOperationName(mainCheckout()))
    expect(mainOperationName(mainCheckout())).toBe(':main:/code/shop')
  })
})

describe('mainCheckoutOf', () => {
  const state = {
    repository: repository('shop'),
    environments: [
      environment({ path: '/code/shop/.worktrees/feature--login' }),
      environment({ name: 'fix/cart', path: null }),
    ],
    main: mainCheckout(),
  }

  it('is the main checkout when the folder is inside it but not inside a worktree', () => {
    expect(mainCheckoutOf(state, '/code/shop/src')).toBe(state.main)
    expect(mainCheckoutOf(state, '/code/shop/.worktrees/feature--login')).toBeUndefined()
    expect(mainCheckoutOf(state, '/code/worktrees/feature--login')).toBeUndefined()
  })

  it('is unknown before wt info --main has answered, when it failed, and while wt ls fails', () => {
    expect(mainCheckoutOf({ ...state, main: undefined }, '/code/shop')).toBeUndefined()
    expect(mainCheckoutOf({
      ...state,
      main: new Error('Cannot connect to the Docker daemon.'),
    }, '/code/shop')).toBeUndefined()
    expect(mainCheckoutOf({ repository: state.repository, main: state.main }, '/code/shop')).toBe(state.main)
  })
})

describe('mainRequest', () => {
  const shop = repository('shop')

  it('runs docker in the project directory, with the command in the title of the progress', () => {
    expect(mainRequest({
      kind: 'main',
      repository: shop,
      main: mainCheckout({ projectDirectory: '/code/host' }),
    }, 'restart')).toEqual({
      repository: shop,
      name: ':main:/code/host',
      program: 'docker',
      args: ['compose', '-p', 'shop', 'restart'],
      cwd: '/code/host',
      title: 'Restarting shop: docker compose restart',
      activity: 'restarting',
    })
  })

  it('takes another title, and has nothing to stop without a project', () => {
    expect(mainRequest({
      kind: 'main',
      repository: shop,
      main: mainCheckout(),
    }, 'start', 'Starting shop first')).toMatchObject({ title: 'Starting shop first', activity: 'starting' })
    expect(mainRequest({
      kind: 'main',
      repository: shop,
      main: mainCheckout({ projectName: null }),
    }, 'stop')).toBeUndefined()
  })
})
