import type { ProcessOutputHandler } from '../operations/process.js'
import { createHash, randomUUID } from 'node:crypto'
import { access, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { WtError } from '../errors.js'
import { repositoryInfo } from '../git/repository.js'
import { checkInterrupted, run } from '../operations/process.js'
import { writeAtomicFile } from '../state/atomic-file.js'
import { StateStore } from '../state/store.js'
import { withPausedContainers } from './pause.js'

export async function docker(args: string[], cwd: string, { project, timeout }: { project?: string, timeout?: number } = {}): Promise<string> {
  return run('docker', args, cwd, {
    env: project !== undefined
      ? { ...process.env, COMPOSE_PROJECT_NAME: project }
      : process.env,
    timeout,
  })
}

export interface ComposeSource { project: string, workingDir: string, files: string[], sourceVolumes?: Record<string, string>, sourceOverride?: string }

/**
 * Maps the source project's Compose files to their counterparts in the
 * worktree, where those exist. `present` decides for a path relative to the
 * worktree, so the mapping can be known before the worktree is created.
 */
export async function composeFilesForWorktree(files: string[], sourceWorktree: string, targetWorktree: string, present?: (file: string) => Promise<boolean>) {
  const sourceRoot = await realpath(sourceWorktree).catch(() => resolve(sourceWorktree))
  return Promise.all(files.map(async (file) => {
    const canonicalFile = await realpath(file).catch(() => resolve(file))
    const relativeFile = relative(sourceRoot, canonicalFile)
    if (relativeFile === '..' || relativeFile.startsWith(`..${sep}`) || isAbsolute(relativeFile))
      return file
    const targetFile = resolve(targetWorktree, relativeFile)
    if (present !== undefined) {
      return await present(relativeFile)
        ? targetFile
        : file
    }
    try {
      await access(targetFile)
      return targetFile
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return file
      throw error
    }
  }))
}

export async function discoverComposeSource(worktree: string): Promise<ComposeSource> {
  const expectedWorkingDir = await realpath(worktree).catch(() => resolve(worktree))
  const repository = await repositoryInfo(worktree).catch(() => undefined)
  const managedStates = repository
    ? await new StateStore(repository.gitCommonDir).list()
    : []
  const projects = new Map<string, ComposeSource>()
  for (const { project, labeledFiles } of await checkoutContainers(expectedWorkingDir)) {
    const managed = managedStates.find(state => state.projectName === project)
    if (repository !== undefined && managed === undefined && labeledFiles.split(',').some(path => resolve(path).startsWith(`${join(repository.gitCommonDir, 'wt')}${sep}`)))
      throw new Error(`Compose project ${project} uses a wt volume override but its state is unavailable. Restore the source state before cloning.`)
    const files = managed
      ? await composeFilesForWorktree(managed.composeFiles, managed.sourceWorktreePath, managed.path)
      : labeledFiles.split(',').filter(Boolean)
    const previous = projects.get(project)
    if (previous && JSON.stringify(previous.files) !== JSON.stringify(files))
      throw new Error(`Compose containers for ${project} disagree about their config files. Recreate the source services with the intended file list.`)
    projects.set(project, {
      project,
      workingDir: expectedWorkingDir,
      files,
      sourceVolumes: managed?.volumes,
      sourceOverride: managed?.overridePath,
    })
  }
  return singleComposeSource(projects)
}

/**
 * The Compose projects whose containers, running or not, have `directory` as
 * their project directory, sorted by name, each with the Compose files that
 * its first container was created from.
 */
export async function checkoutProjects(directory: string) {
  const projects = new Map<string, string[]>()
  for (const { project, labeledFiles } of await checkoutContainers(await realpath(directory).catch(() => resolve(directory)))) {
    if (!projects.has(project))
      projects.set(project, labeledFiles.split(',').filter(Boolean))
  }
  return [...projects].map(([name, files]) => ({ name, files })).sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * The Compose project and config files of each container whose project
 * directory, with symbolic links resolved, is `directory`.
 */
async function checkoutContainers(directory: string) {
  const paths = new Map<string, string>()
  const containers: { project: string, labeledFiles: string }[] = []
  for (const [project, labeledDirectory, labeledFiles] of await composeContainerLabels(directory)) {
    if (!project || !labeledDirectory)
      continue
    const canonical = paths.get(labeledDirectory) ?? await realpath(labeledDirectory).catch(() => resolve(labeledDirectory))
    paths.set(labeledDirectory, canonical)
    if (canonical !== directory)
      continue
    containers.push({ project, labeledFiles })
  }
  return containers
}

async function composeContainerLabels(worktree: string) {
  const label = (key: string) => `{{json (.Label "com.docker.compose.project${key}")}}`
  const rows = await docker([
    'ps',
    '-a',
    '--filter',
    'label=com.docker.compose.project.working_dir',
    '--format',
    [
      label(''),
      label('.working_dir'),
      label('.config_files'),
    ].join('\t'),
  ], worktree)
  return rows.split('\n').filter(Boolean).map(row => row.split('\t').map(field => JSON.parse(field) as string))
}

function singleComposeSource(projects: Map<string, ComposeSource>) {
  if (projects.size !== 1)
    throw new WtError('no_compose_project', projects.size ? 'Multiple Compose projects match this worktree; stop or disambiguate them.' : 'No Compose project found for this worktree. Start it with the Git checkout root as the Compose project directory.')
  const [source] = projects.values()
  if (source.files.length === 0)
    throw new Error(`No Compose config files found for project ${source.project}.`)
  return source
}

export function isExternalComposeVolume(volume: unknown): boolean {
  if (typeof volume !== 'object' || volume === null)
    return false
  return (volume as { external?: unknown }).external === true || typeof (volume as { external?: unknown }).external === 'object'
}

export async function resolveSourceVolumes(
  project: string,
  cwd: string,
  files: string[],
  managedVolumes: Record<string, string> = {},
  required: Record<string, string> = {},
): Promise<Record<string, string>> {
  const config = JSON.parse(await docker(composeArgs(files, undefined, project, cwd, [
    'config',
    '--format',
    'json',
  ]), cwd, { project })) as { volumes?: Record<string, { name?: string, external?: boolean }> }
  const listed = await docker([
    'volume',
    'ls',
    '--filter',
    `label=com.docker.compose.project=${project}`,
    '--format',
    '{{.Name}}',
  ], cwd)
  const available = new Set(listed.split('\n'))
  const volumes = new Map<string, string>()
  const missing = new Set(Object.keys(required))
  for (const [logical, definition] of Object.entries(config.volumes ?? {})) {
    if (isExternalComposeVolume(definition))
      continue
    const managed = Object.hasOwn(managedVolumes, logical)
      ? managedVolumes[logical]
      : undefined
    const candidate = managed ?? definition.name
    if (candidate !== undefined && (managed !== undefined || available.has(candidate))) {
      try {
        await docker(['volume', 'inspect', candidate], cwd)
        volumes.set(logical, candidate)
        missing.delete(logical)
        continue
      }
      catch (error) {
        if (!/no such volume/i.test((error as Error).message))
          throw error
      }
    }
    missing.add(logical)
  }
  if (missing.size > 0)
    throw new Error(`Source project ${project} is missing volume data for: ${[...missing].join(', ')}. Restore the source volumes before retrying.`)
  return Object.fromEntries(volumes)
}

const defaultCopyImage = 'debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0'

export async function prepareVolumeCopy(cwd: string) {
  const image = process.env.WT_VOLUME_COPY_IMAGE ?? defaultCopyImage
  try {
    await docker(['image', 'inspect', image], cwd)
  }
  catch (error) {
    if (!/no such image/i.test((error as Error).message))
      throw error
    await docker(['pull', image], cwd)
  }
  return image
}

/** How many volumes are copied at the same time. */
const volumeCopyConcurrency = 3

/** How cloneNamedVolumes copies the volumes. */
export interface VolumeCopy {
  /** The image that prepareVolumeCopy returned. */
  image: string
  /** Pauses the running containers that mount a source volume while the volumes are copied. */
  pauseSource: boolean
}

/**
 * Clones the source volumes into new volumes of `owner` and returns them by
 * logical name in the order of `sources`. Each new volume is passed to
 * `onVolume` before it is created, one call at a time, so cleanup finds it
 * after a failure. The volumes are created one after the other and then
 * copied `volumeCopyConcurrency` at a time. With `pauseSource`, the
 * containers that use the source volumes are paused before the first copy
 * and unpaused once the last one has settled.
 */
export async function cloneNamedVolumes(
  sources: Record<string, string>,
  owner: { repositoryId: string, name: string },
  cwd: string,
  { image, pauseSource }: VolumeCopy,
  onVolume: (volume: string, mapping: Record<string, string>) => Promise<void>,
): Promise<Record<string, string>> {
  const { repositoryId: repoId, name } = owner
  const mapping = new Map<string, string>()
  const copies: { source: string, target: string, sourceBefore: string }[] = []
  for (const [logicalName, source] of Object.entries(sources)) {
    const target = `wt-${repoId}-${worktreeResourceName(name)}-${randomUUID()}`
    mapping.set(logicalName, target)
    await onVolume(target, Object.fromEntries(mapping))
    const sourceBefore = await docker([
      'volume',
      'inspect',
      '--format',
      '{{json .}}',
      source,
    ], cwd)
    await docker([
      'volume',
      'create',
      '--label',
      `com.wt.repository=${repoId}`,
      '--label',
      `com.wt.worktree=${name}`,
      target,
    ], cwd)
    const targetLabelsRaw = await docker([
      'volume',
      'inspect',
      '--format',
      '{{json .Labels}}',
      target,
    ], cwd)
    const targetLabels = JSON.parse(targetLabelsRaw || 'null') as Record<string, string> | null
    if (targetLabels?.['com.wt.repository'] !== repoId || targetLabels['com.wt.worktree'] !== name)
      throw new Error(`Refusing to clone data into volume ${target}: ownership labels do not match this repository and worktree.`)
    copies.push({ source, target, sourceBefore })
  }
  const copyAll = async () => forEachLimited(copies, volumeCopyConcurrency, async ({ source, target, sourceBefore }) => {
    await docker([
      'run',
      '--rm',
      // As PID 1, bash would ignore an interrupt; docker-init passes it on to the whole copy.
      '--init',
      '-e',
      'TINI_KILL_PROCESS_GROUP=1',
      '-v',
      `${source}:/src:ro`,
      '-v',
      `${target}:/dst`,
      image,
      'bash',
      '-c',
      'set -o pipefail; tar --sparse --xattrs --acls -C /src -cf - . | tar --xattrs --xattrs-include="*" --acls --numeric-owner -C /dst -xpf -',
    ], cwd)
    const sourceAfter = await docker([
      'volume',
      'inspect',
      '--format',
      '{{json .}}',
      source,
    ], cwd)
    // This metadata changes when the volume is removed or recreated, but not when data is written to it.
    if (sourceBefore !== sourceAfter)
      throw new Error(`Source volume ${source} was removed or recreated while it was being cloned. Retry once the source project is stable.`)
  })
  await (pauseSource
    ? withPausedContainers(Object.values(sources), cwd, copyAll)
    : copyAll())
  return Object.fromEntries(mapping)
}

/**
 * Runs `task` for each item, at most `limit` at a time. After a task fails or
 * the operation is interrupted, it starts no further tasks, waits for the
 * running ones to settle, and throws the first error.
 */
async function forEachLimited<T>(items: T[], limit: number, task: (item: T) => Promise<void>) {
  const errors: unknown[] = []
  const workers = Math.min(limit, items.length)
  let next = 0
  const worker = async () => {
    while (errors.length === 0 && next < items.length) {
      const item = items[next++]
      try {
        checkInterrupted()
        await task(item)
      }
      catch (error) {
        errors.push(error)
      }
    }
  }
  await Promise.all(Array.from({ length: workers }, worker))
  if (errors.length > 0)
    throw errors[0]
}

export function composeArgs(files: string[], override: string | undefined, project: string, worktree: string, args: string[]) {
  return [
    'compose',
    '--project-directory',
    worktree,
    ...files.flatMap(file => ['-f', file]),
    ...(override !== undefined
      ? ['-f', override]
      : []),
    '-p',
    project,
    ...args,
  ]
}

export async function runCompose(
  state: { projectName: string, path: string, overridePath: string },
  files: string[],
  args: string[],
  options: { cwd?: string, inherit?: boolean, onOutput?: ProcessOutputHandler } = {},
) {
  const { cwd = state.path, ...output } = options
  return run('docker', composeArgs(files, state.overridePath, state.projectName, state.path, args), cwd, {
    ...output,
    env: { ...process.env, COMPOSE_PROJECT_NAME: state.projectName },
  })
}

export async function writeVolumeOverride(path: string, volumes: Record<string, string>) {
  const entries = Object.entries(volumes).map(([key, name]) => `  ${JSON.stringify(key)}: !override\n    external: true\n    name: ${JSON.stringify(name)}`).join('\n')
  await writeAtomicFile(path, entries
    ? `volumes:\n${entries}\n`
    : 'volumes: {}\n')
}

export function repositoryIdentifier(gitCommonDir: string, repositoryRoot = gitCommonDir) {
  const identity = gitCommonDir === join(repositoryRoot, '.git')
    ? repositoryRoot
    : gitCommonDir
  const slug = basename(identity).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24)
  return `${slug}-${createHash('sha256').update(identity).digest('hex').slice(0, 8)}`
}

export function worktreeResourceName(name: string) {
  return name.toLowerCase()
    .replaceAll('/', '--')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function overridePath(gitCommonDir: string, name: string) {
  return join(gitCommonDir, 'wt', `${encodeURIComponent(name)}.compose.yml`)
}
