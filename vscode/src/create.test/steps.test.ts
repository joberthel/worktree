import type { FakeQuickInput } from '../../test/vscode.js'
import type { EnvironmentNode } from '../tree.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api, choose, create, enter, environment, resetWorld, script, setup, shop, world } from '../../test/create.js'
import { fake, QuickInputButtons, QuickPickItemKind } from '../../test/vscode.js'
import { itemCommands } from '../commands.js'
import { nameProblem, readyTitles } from '../create.js'

beforeEach(() => {
  resetWorld()
})

describe('the name', () => {
  it('follows the rules of wt and is not taken, regardless of case', () => {
    expect(nameProblem('feature/checkout', ['feature/login'])).toBeUndefined()
    expect(nameProblem('-x', [])).toBe('Name must be a slash-separated path of letters, digits, dots, underscores, or hyphens.')
    expect(nameProblem('feature//x', [])).toBe('Name must be a slash-separated path of letters, digits, dots, underscores, or hyphens.')
    expect(nameProblem('a..b', [])).toBe('Name segments must not contain .. or end with . or .lock.')
    expect(nameProblem('x/main.lock', [])).toBe('Name segments must not contain .. or end with . or .lock.')
    expect(nameProblem('Feature/Login', ['feature/login'])).toBe('An environment named Feature/Login exists already.')
  })
})

describe('create environment', () => {
  it('asks for the name and the start point, creates the environment from HEAD, and reveals it when it is ready', async () => {
    const { run, context } = setup()
    world.after = [
      {
        repository: shop,
        environments: [
          environment('feature/login'),
          environment('feature/checkout', { url: 'https://feature--checkout.orb.local' }),
        ],
      },
    ]
    fake.answer = () => readyTitles.openUrl
    script((input) => {
      expect(input).toMatchObject({
        kind: 'inputBox',
        title: 'Create Environment',
        step: 1,
        totalSteps: 2,
        buttons: [],
        prompt: 'Worktree name, also used for the new branch. Press Enter to continue.',
        placeholder: 'Worktree name',
      })
      input.type('feature/login')
      expect(input.validationMessage).toBe('An environment named feature/login exists already.')
      enter('feature/checkout')(input)
    }, async (input) => {
      expect(input).toMatchObject({
        kind: 'quickPick',
        step: 2,
        totalSteps: 2,
        buttons: [QuickInputButtons.Back],
        placeholder: 'Branch for feature/checkout',
      })
      await vi.waitFor(() => expect(input.items).toHaveLength(3))
      expect(input.items).toEqual([
        expect.objectContaining({ label: 'New branch from HEAD', description: 'main', detail: 'wt create feature/checkout' }),
        expect.objectContaining({ label: 'New branch from another ref...', detail: 'wt create feature/checkout --from <ref>' }),
        expect.objectContaining({ label: 'Check out an existing branch...', detail: 'local or remote · wt create feature/checkout --branch <branch>' }),
      ])
      input.choose('New branch from HEAD')
    })
    await create()
    const request = run.mock.calls[0][0]
    expect(request).toMatchObject({
      repository: shop,
      name: 'feature/checkout',
      args: ['create', 'feature/checkout'],
      title: 'Creating feature/checkout',
      activity: 'creating',
      showOutput: true,
    })
    const node: EnvironmentNode = {
      kind: 'environment',
      repository: shop,
      environment: environment('feature/checkout', { url: 'https://feature--checkout.orb.local' }),
    }
    expect(request.find?.()).toEqual(node)
    expect(context.reveal).toHaveBeenCalledWith(node)
    expect(fake.messages).toEqual([
      {
        severity: 'information',
        message: 'feature/checkout is ready at https://feature--checkout.orb.local',
        items: [readyTitles.openInNewWindow, readyTitles.openUrl],
      },
    ])
    expect(fake.executed).toEqual([
      {
        command: itemCommands.openUrl,
        args: [node],
      },
    ])
  })

  it('creates a new branch from another ref, and goes back from the ref to the start point and from there to the name, which it keeps', async () => {
    const { run } = setup()
    world.git['/code/shop symbolic-ref'] = new Error('fatal: ref HEAD is not a symbolic ref')
    script(enter('feature/checkout'), choose('New branch from another ref...'), async (input) => {
      expect(input).toMatchObject({
        step: undefined,
        totalSteps: undefined,
        buttons: [QuickInputButtons.Back],
        placeholder: 'Branch, tag or other ref to create feature/checkout from',
      })
      await vi.waitFor(() => expect(input.busy).toBe(false))
      expect(input.items).toEqual([
        { label: 'Branches', kind: QuickPickItemKind.Separator },
        { label: '$(git-branch) main', description: 'checked out at /code/shop', ref: 'main' },
        { label: '$(git-branch) feature/login', description: undefined, ref: 'feature/login' },
        { label: 'Remote branches', kind: QuickPickItemKind.Separator },
        { label: '$(cloud) origin/feature/cart', description: undefined, ref: 'origin/feature/cart' },
        { label: 'Tags', kind: QuickPickItemKind.Separator },
        { label: '$(tag) v1.0.0', description: undefined, ref: 'v1.0.0' },
      ])
      input.type('main')
      expect(input.items).toHaveLength(7)
      input.type('a1b2c3d')
      expect(input.items.at(-1)).toEqual({ label: 'a1b2c3d', description: 'typed ref', ref: 'a1b2c3d' })
      expect(input.activeItems).toEqual([
        input.items.at(-1),
      ])
      input.trigger(QuickInputButtons.Back)
    }, async (input) => {
      await vi.waitFor(() => expect(input.items).toHaveLength(3))
      expect(input.items[0].description).toBe('detached HEAD')
      input.trigger(QuickInputButtons.Back)
    }, (input) => {
      expect(input.value).toBe('feature/checkout')
      input.accept()
    }, choose('New branch from another ref...'), async (input) => {
      await vi.waitFor(() => expect(input.busy).toBe(false))
      // A fragment that a listed ref matches filters the list, and Enter picks that ref.
      input.type('v1')
      expect(input.items).toHaveLength(7)
      expect(input.activeItems.map(({ label }) => label)).toEqual(['$(tag) v1.0.0'])
      input.accept()
    })
    await create()
    expect(run.mock.calls[0][0].args).toEqual([
      'create',
      'feature/checkout',
      '--from',
      'v1.0.0',
    ])
  })

  it('checks out a listed or typed branch, without tags, and lists none when Git fails', async () => {
    const { run } = setup()
    world.git['/code/shop symbolic-ref'] = '\n'
    script(enter('review'), async (input) => {
      await vi.waitFor(() => expect(input.items).toHaveLength(3))
      expect(input.items[0].description).toBe('detached HEAD')
      input.choose('Check out an existing branch...')
    }, async (input) => {
      expect(input.placeholder).toBe('Branch to check out in review')
      await vi.waitFor(() => expect(input.busy).toBe(false))
      expect(input.items.map(({ label }) => label)).toEqual([
        'Branches',
        '$(git-branch) main',
        '$(git-branch) feature/login',
        'Remote branches',
        '$(cloud) origin/feature/cart',
      ])
      input.choose('$(cloud) origin/feature/cart')
    })
    await create()
    expect(run.mock.calls[0][0].args).toEqual([
      'create',
      'review',
      '--branch',
      'origin/feature/cart',
    ])
    world.git['/code/shop for-each-ref'] = new Error('git failed')
    script(enter('review'), choose('Check out an existing branch...'), async (input) => {
      await vi.waitFor(() => expect(input.busy).toBe(false))
      expect(input.items).toEqual([])
      input.type('feature/remote-only')
      expect(input.items).toEqual([
        { label: 'feature/remote-only', description: 'typed branch, looked up on the remotes', ref: 'feature/remote-only' },
      ])
      input.choose('feature/remote-only')
    })
    await create()
    expect(run.mock.calls[1][0].args).toEqual([
      'create',
      'review',
      '--branch',
      'feature/remote-only',
    ])
  })

  it('offers to check out the local branch that has the name already, instead of new branches', async () => {
    const { run } = setup()
    script(enter('main'), async (input) => {
      await vi.waitFor(() => expect(input.items).toHaveLength(2))
      expect(input.items).toEqual([
        expect.objectContaining({ label: 'Check out existing branch main', description: 'a local branch has the name already', detail: 'wt create main --branch main' }),
        expect.objectContaining({ label: 'Check out an existing branch...' }),
      ])
      input.choose('Check out existing branch main')
    })
    await create()
    expect(run.mock.calls[0][0].args).toEqual([
      'create',
      'main',
      '--branch',
      'main',
    ])
  })

  it('creates nothing when the user closes a step', async () => {
    const { run } = setup()
    const close = (input: FakeQuickInput) => input.hide()
    script(close)
    await create()
    script(enter('a'), close)
    await create()
    script(enter('a'), choose('New branch from another ref...'), close)
    await create()
    expect(run).not.toHaveBeenCalled()
    expect(fake.quickInputs).toHaveLength(6)
  })

  it('does nothing without a repository', async () => {
    const { run } = setup()
    world.states = []
    await create()
    expect(fake.quickInputs).toEqual([])
    expect(run).not.toHaveBeenCalled()
  })
})

describe('create environment in a workspace with several repositories', () => {
  beforeEach(() => {
    world.states = [
      {
        repository: shop,
        environments: [
          environment('feature/login'),
        ],
      },
      {
        repository: api,
        environments: [
          environment('feature/api'),
        ],
      },
    ]
    world.git['/code/api symbolic-ref'] = 'develop\n'
  })

  it('asks for the repository first, starting with the one of the active editor, and checks the name against its environments', async () => {
    const { run } = setup()
    fake.activeEditor = {
      document: {
        uri: { scheme: 'file', fsPath: '/code/api/src/index.ts' },
      },
    }
    script(async (input) => {
      expect(input).toMatchObject({
        step: 1,
        totalSteps: 3,
        buttons: [],
        placeholder: 'Repository to create the environment in',
      })
      await vi.waitFor(() => expect(input.busy).toBe(false))
      expect(input.items.map(({ label, description }) => [label, description])).toEqual([
        ['shop', '/code/shop'],
        ['api', '/code/api'],
      ])
      expect(input.activeItems.map(({ label }) => label)).toEqual(['api'])
      input.choose('shop')
    }, (input) => {
      expect(input).toMatchObject({
        step: 2,
        totalSteps: 3,
        buttons: [QuickInputButtons.Back],
      })
      input.type('feature/api')
      expect(input.validationMessage).toBeUndefined()
      input.trigger(QuickInputButtons.Back)
    }, choose('api'), (input) => {
      expect(input.value).toBe('feature/api')
      expect(input.validationMessage).toBe('An environment named feature/api exists already.')
      enter('fix/cart')(input)
    }, async (input) => {
      expect(input).toMatchObject({ step: 3, totalSteps: 3 })
      await vi.waitFor(() => expect(input.items).toHaveLength(3))
      expect(input.items[0].description).toBe('develop')
      input.choose('New branch from HEAD')
    })
    await create()
    expect(run.mock.calls[0][0]).toMatchObject({
      repository: api,
      args: ['create', 'fix/cart'],
    })
  })

  it('starts with the first repository without an active file editor, and stops when the user closes the pick', async () => {
    const { run } = setup()
    fake.activeEditor = {
      document: {
        uri: { scheme: 'untitled', fsPath: 'Untitled-1' },
      },
    }
    script(async (input) => {
      await vi.waitFor(() => expect(input.busy).toBe(false))
      expect(input.activeItems.map(({ label }) => label)).toEqual(['shop'])
      input.hide()
    })
    await create()
    expect(run).not.toHaveBeenCalled()
  })

  it('starts with the innermost repository of the active editor, such as a plugin nested in its host checkout', async () => {
    setup()
    const plugin = {
      commonDir: '/code/shop/custom/plugins/cart/.git',
      realCommonDir: '/code/shop/custom/plugins/cart/.git',
      name: 'cart',
      cwd: '/code/shop/custom/plugins/cart',
      folders: ['/code/shop/custom/plugins/cart'],
    }
    world.states.push({ repository: plugin, environments: [] })
    fake.activeEditor = {
      document: {
        uri: { scheme: 'file', fsPath: '/code/shop/custom/plugins/cart/src/Cart.php' },
      },
    }
    script(async (input) => {
      await vi.waitFor(() => expect(input.busy).toBe(false))
      expect(input.activeItems.map(({ label }) => label)).toEqual(['cart'])
      input.hide()
    })
    await create()
  })

  it('creates the environment in the repository of the row it was run from, without asking for it', async () => {
    const { run } = setup()
    script((input) => {
      expect(input).toMatchObject({ step: 1, totalSteps: 2, buttons: [] })
      enter('feature/api')(input)
    }, choose('New branch from HEAD'))
    world.states[1] = { repository: api }
    await create({ kind: 'repository', state: world.states[1] })
    expect(run.mock.calls[0][0]).toMatchObject({
      repository: api,
      args: ['create', 'feature/api'],
    })
  })
})
