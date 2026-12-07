import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inspectMainCheckout } from './main-checkout.js'

const mocks = vi.hoisted(() => ({
  repositoryInfo: vi.fn(),
  git: vi.fn(),
  checkoutProjects: vi.fn(),
  inspectProject: vi.fn(),
  locateHost: vi.fn(),
}))
vi.mock('../git/repository.js', () => ({ repositoryInfo: mocks.repositoryInfo, git: mocks.git }))
vi.mock('../docker/compose.js', () => ({ checkoutProjects: mocks.checkoutProjects }))
vi.mock('./attached.js', () => ({ locateHost: mocks.locateHost }))
vi.mock('./manage.js', async original => ({
  ...await original<typeof import('./manage.js')>(),
  inspectProject: mocks.inspectProject,
}))

describe('inspecting the main checkout', () => {
  let base: string
  let root: string

  const container = (state: string, status: string) => ({
    name: `shop-${state}-1`,
    service: state,
    number: 1,
    oneOff: false,
    state,
    status,
    domains: [],
    ports: [],
  })

  beforeEach(async () => {
    vi.resetAllMocks()
    base = await mkdtemp(join(tmpdir(), 'wt-main-'))
    root = await realpath(base)
    mocks.repositoryInfo.mockResolvedValue({
      root: join(root, 'worktree'),
      gitCommonDir: join(root, '.git'),
      repositoryRoot: root,
    })
    mocks.git.mockResolvedValue('main')
  })

  afterEach(async () => rm(base, { recursive: true, force: true }))

  it('reports the project of the main checkout, not of the current worktree', async () => {
    const containers = [
      container('running', 'Up 1 second'),
      container('exited', 'Exited (0) 1 second ago'),
    ]
    mocks.checkoutProjects.mockResolvedValue([
      {
        name: 'shop',
        files: ['/a.yml', '/b.yml'],
      },
    ])
    mocks.inspectProject.mockResolvedValue(containers)
    expect(await inspectMainCheckout('/somewhere')).toEqual({
      path: root,
      branch: 'main',
      projectDirectory: root,
      projectName: 'shop',
      configFiles: ['/a.yml', '/b.yml'],
      dockerStatus: 'running (1 exited)',
      containers,
    })
    expect(mocks.repositoryInfo).toHaveBeenCalledWith('/somewhere')
    expect(mocks.git).toHaveBeenCalledWith(['branch', '--show-current'], root)
    expect(mocks.checkoutProjects).toHaveBeenCalledWith(root)
    expect(mocks.inspectProject).toHaveBeenCalledWith('shop', root)
  })

  it('reports a checkout without containers as having no project yet', async () => {
    mocks.git.mockResolvedValue('')
    mocks.checkoutProjects.mockResolvedValue([])
    expect(await inspectMainCheckout(root)).toEqual({
      path: root,
      branch: undefined,
      projectDirectory: root,
      projectName: undefined,
      configFiles: [],
      dockerStatus: 'missing',
      containers: [],
    })
    expect(mocks.inspectProject).not.toHaveBeenCalled()
  })

  it('leaves out the branch when Git cannot tell it', async () => {
    mocks.git.mockRejectedValue(new Error('not a work tree'))
    mocks.checkoutProjects.mockResolvedValue([])
    expect((await inspectMainCheckout(root)).branch).toBeUndefined()
  })

  it('reports several projects as an error instead of picking one', async () => {
    mocks.checkoutProjects.mockResolvedValue([
      { name: 'a', files: [] },
      { name: 'b', files: [] },
    ])
    expect(await inspectMainCheckout(root)).toEqual({
      path: root,
      branch: 'main',
      projectDirectory: root,
      configFiles: [],
      dockerStatus: 'unknown',
      containers: [],
      error: `Multiple Compose projects have containers in ${root}: a, b. Remove the ones you no longer need with docker compose -p <project> down.`,
    })
    expect(mocks.inspectProject).not.toHaveBeenCalled()
  })

  it('fails when host.path of a nested repository is not a Git checkout', async () => {
    await writeFile(join(root, '.wt.yml'), 'host:\n  path: missing\n')
    const { locateHost } = await vi.importActual<typeof import('./attached.js')>('./attached.js')
    mocks.locateHost.mockImplementation(locateHost)
    mocks.repositoryInfo.mockImplementation(async (cwd: string) => {
      if (cwd === join(root, 'missing'))
        throw new Error('not a git repository')
      return {
        root,
        gitCommonDir: join(root, '.git'),
        repositoryRoot: root,
      }
    })
    await expect(inspectMainCheckout(root)).rejects.toThrow(`host.path missing does not point to a Git checkout: ${join(root, 'missing')}`)
    expect(mocks.checkoutProjects).not.toHaveBeenCalled()
  })

  it('reports the host checkout\'s project for a nested repository', async () => {
    await writeFile(join(root, '.wt.yml'), 'host:\n  path: ../..\n')
    mocks.locateHost.mockResolvedValue({
      host: { root: '/code/shop' },
      mountPath: 'custom/plugins/demo',
    })
    mocks.checkoutProjects.mockResolvedValue([
      {
        name: 'shop',
        files: ['/code/shop/compose.yml'],
      },
    ])
    mocks.inspectProject.mockResolvedValue([])
    expect(await inspectMainCheckout(root)).toMatchObject({
      path: root,
      projectDirectory: '/code/shop',
      projectName: 'shop',
      dockerStatus: 'missing',
    })
    expect(mocks.locateHost).toHaveBeenCalledWith(root, '../..')
    expect(mocks.checkoutProjects).toHaveBeenCalledWith('/code/shop')
    expect(mocks.inspectProject).toHaveBeenCalledWith('shop', '/code/shop')
  })
})
