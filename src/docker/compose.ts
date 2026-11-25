import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, realpath, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { repositoryInfo } from '../git/repository.js'
import { StateStore } from '../state/store.js'

const execFileAsync = promisify(execFile)
export async function docker(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('docker', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  return stdout.trim()
}

export interface ComposeSource { project: string, workingDir: string, files: string[], sourceVolumes?: Record<string, string> }

export async function composeFilesForWorktree(files: string[], sourceWorktree: string, targetWorktree: string) {
  const sourceRoot = await realpath(sourceWorktree).catch(() => resolve(sourceWorktree))
  return Promise.all(files.map(async (file) => {
    const canonicalFile = await realpath(file).catch(() => resolve(file))
    const relativeFile = relative(sourceRoot, canonicalFile)
    if (relativeFile === '..' || relativeFile.startsWith(`..${sep}`) || isAbsolute(relativeFile))
      return file
    const targetFile = resolve(targetWorktree, relativeFile)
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
  const output = await docker([
    'ps',
    '-aq',
    '--filter',
    'label=com.docker.compose.project.working_dir',
  ], worktree)
  const ids = output.split(/\s+/).filter(Boolean)
  const projects = new Map<string, ComposeSource>()
  for (const id of ids) {
    const labels = await docker([
      'inspect',
      '--format',
      '{{json .Config.Labels}}',
      id,
    ], worktree)
    const data = JSON.parse(labels) as Record<string, string>
    const labelWorkingDir = resolve(data['com.docker.compose.project.working_dir'] ?? '')
    const workingDir = await realpath(labelWorkingDir).catch(() => labelWorkingDir)
    if (workingDir !== expectedWorkingDir)
      continue
    const project = data['com.docker.compose.project']
    if (!project)
      continue
    const managed = managedStates.find(state => state.projectName === project && resolve(state.path) === workingDir)
    const labeledFiles = (data['com.docker.compose.project.config_files'] ?? '').split(',').filter(Boolean)
    const ownOverride = repository
      ? overridePath(repository.gitCommonDir, basename(worktree))
      : undefined
    const files = managed
      ? await composeFilesForWorktree(managed.composeFiles, managed.sourceWorktreePath, managed.path)
      : labeledFiles.filter(file => resolve(file) !== ownOverride)
    projects.set(project, {
      project,
      workingDir,
      files,
      ...(managed?.volumes === undefined
        ? {}
        : { sourceVolumes: managed.volumes }),
    })
  }
  if (projects.size !== 1)
    throw new Error(projects.size ? 'Multiple Compose projects match this worktree; stop or disambiguate them.' : 'No Compose project found for this worktree.')
  return [
    ...projects.values(),
  ][0]
}

export interface NamedVolume { source: string, target: string }
export function isExternalComposeVolume(volume: unknown): boolean {
  if (typeof volume !== 'object' || volume === null)
    return false
  return (volume as { external?: unknown }).external === true || typeof (volume as { external?: unknown }).external === 'object'
}

interface CloneNamedVolumesOptions { onVolume?: (mapping: Record<string, string>) => Promise<void>, sourceVolumes?: Record<string, string> }
export async function cloneNamedVolumes(project: string, repoId: string, name: string, cwd: string, files: string[], options: CloneNamedVolumesOptions = {}): Promise<Record<string, string>> {
  const config = JSON.parse(await docker([
    'compose',
    '--project-directory',
    cwd,
    ...files.flatMap(file => ['-f', file]),
    'config',
    '--format',
    'json',
  ], cwd)) as { volumes?: Record<string, unknown> }
  const externalNames = new Set(Object.entries(config.volumes ?? {}).filter(([, volume]) => isExternalComposeVolume(volume)).map(([key]) => key))
  const output = await docker([
    'ps',
    '-aq',
    '--filter',
    `label=com.docker.compose.project=${project}`,
  ], cwd)
  const ids = output.split(/\s+/).filter(Boolean)
  const sources = new Set<string>()
  for (const [logicalName, volume] of Object.entries(options.sourceVolumes ?? {})) {
    if (!externalNames.has(logicalName))
      sources.add(`${logicalName}\0${volume}`)
  }
  for (const id of ids) {
    const raw = await docker([
      'inspect',
      '--format',
      '{{json .Mounts}}',
      id,
    ], cwd)
    const mounts = JSON.parse(raw) as Array<{ Type: string, Name?: string, Driver?: string }>
    for (const mount of mounts) {
      if (mount.Type !== 'volume' || mount.Name === undefined || mount.Name.length === 0)
        continue
      const volume = await docker([
        'volume',
        'inspect',
        '--format',
        '{{json .Labels}}',
        mount.Name,
      ], cwd)
      const labels = JSON.parse(volume || 'null') as Record<string, string> | null
      const logicalName = labels?.['com.docker.compose.volume']
      if (labels?.['com.docker.compose.project'] === project && logicalName !== undefined && logicalName.length > 0 && !externalNames.has(logicalName))
        sources.add(`${logicalName}\0${mount.Name}`)
    }
  }
  const mapping: Record<string, string> = {}
  const sourcesToClone = [...sources].map((entry) => {
    const [logicalName, source] = entry.split('\0') as [string, string]
    return {
      logicalName,
      source,
      target: `wt-${repoId}-${worktreeResourceName(name)}-${worktreeResourceName(logicalName)}`,
    }
  })
  const targetNames = new Map<string, string>()
  for (const { logicalName, target } of sourcesToClone) {
    const previousName = targetNames.get(target)
    if (previousName !== undefined)
      throw new Error(`Docker volume names ${previousName} and ${logicalName} resolve to the same worktree volume name ${target}.`)
    targetNames.set(target, logicalName)
  }
  for (const { logicalName, source, target } of sourcesToClone) {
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
    mapping[logicalName] = target
    if (options.onVolume)
      await options.onVolume({ ...mapping })
    await docker([
      'run',
      '--rm',
      '-v',
      `${source}:/src:ro`,
      '-v',
      `${target}:/dst`,
      'alpine:3.20',
      'sh',
      '-c',
      'cd /src && tar cf - . | (cd /dst && tar xpf -)',
    ], cwd)
  }
  return mapping
}

export function composeArgs(files: string[], override: string, project: string, worktree: string, args: string[]) {
  return [
    'compose',
    '--project-directory',
    worktree,
    ...files.flatMap(file => ['-f', file]),
    '-f',
    override,
    '-p',
    project,
    ...args,
  ]
}

export async function writeVolumeOverride(path: string, volumes: Record<string, string>) {
  const entries = Object.entries(volumes).map(([key, name]) => `  ${key}:\n    external: true\n    name: ${JSON.stringify(name)}`).join('\n')
  await writeFile(path, entries
    ? `volumes:\n${entries}\n`
    : 'volumes: {}\n', { mode: 0o600 })
}

export function repositoryIdentifier(repositoryRoot: string) {
  return `${basename(repositoryRoot).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24)}-${createHash('sha256').update(repositoryRoot).digest('hex').slice(0, 8)}`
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
