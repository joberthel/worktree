import type { ContainerInfo } from '../docker/containers.js'
import { configPath, loadConfig } from '../config/load.js'
import { checkoutProjects } from '../docker/compose.js'
import { git, repositoryInfo } from '../git/repository.js'
import { locateHost } from './attached.js'
import { inspectProject, summarizeContainers } from './manage.js'

/** The main checkout of a repository and the Compose project that `wt create` copies volumes from. */
export interface MainCheckoutInfo {
  /** The main checkout of the repository, which `wt` does not manage. */
  path: string
  /** The checked-out branch, or undefined for a detached checkout. */
  branch?: string
  /**
   * Where the Compose project runs: the main checkout, or for a nested
   * repository the host checkout from `host.path` of its `.wt.yml`.
   */
  projectDirectory: string
  /** The Compose project, or undefined when it has no containers yet or several projects have. */
  projectName?: string
  /** The Compose files the project's containers were created from, which `docker compose up` needs to start the same project. */
  configFiles: string[]
  dockerStatus: string
  containers: ContainerInfo[]
  /** Why no project could be picked, when several projects have containers in the directory. */
  error?: string
}

/** The directory whose Compose project the worktrees of the main checkout `root` copy their volumes from. */
async function projectDirectory(root: string) {
  const config = await loadConfig(root, await configPath(root, root) ?? null)
  return config.host === undefined
    ? root
    : (await locateHost(root, config.host.path)).host.root
}

async function currentBranch(root: string) {
  const branch = await git(['branch', '--show-current'], root).catch(() => '')
  return branch === ''
    ? undefined
    : branch
}

/**
 * Inspects the Compose project of the repository's main checkout, found like
 * `wt create` finds its source: by the containers whose Compose project
 * directory is the checkout. Without containers there is no project yet.
 * Unlike `wt create`, it does not fail when several projects have containers
 * there: it reports them in `error`.
 */
export async function inspectMainCheckout(cwd: string): Promise<MainCheckoutInfo> {
  const { repositoryRoot } = await repositoryInfo(cwd)
  const directory = await projectDirectory(repositoryRoot)
  const [branch, projects] = await Promise.all([
    currentBranch(repositoryRoot),
    checkoutProjects(directory),
  ])
  const checkout = { path: repositoryRoot, branch, projectDirectory: directory }
  if (projects.length > 1) {
    return {
      ...checkout,
      configFiles: [],
      dockerStatus: 'unknown',
      containers: [],
      error: `Multiple Compose projects have containers in ${directory}: ${projects.map(({ name }) => name).join(', ')}. Remove the ones you no longer need with docker compose -p <project> down.`,
    }
  }
  const [project] = projects
  const containers = project === undefined
    ? []
    : await inspectProject(project.name, directory)
  return {
    ...checkout,
    projectName: project?.name,
    configFiles: project?.files ?? [],
    dockerStatus: summarizeContainers(containers),
    containers,
  }
}
