import type { Document } from 'yaml'
import { Buffer } from 'node:buffer'
import { constants, open, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { isAlias, isMap, isScalar, isSeq, parseAllDocuments, visit } from 'yaml'

/*
 * The order of a Compose project's services: the order in which they first
 * appear in its Compose files. Compose keeps services in a map, so neither
 * `docker compose config` (alphabetical) nor `docker compose config
 * --services` (unstable) reports it, and wt reads the files itself.
 */

/** Where a Compose project's files are, as Compose labels each of its containers. */
export interface ComposeFiles {
  /** The project directory, from `com.docker.compose.project.working_dir`. */
  workingDir: string
  /** The files given with `-f`, in order, from `com.docker.compose.project.config_files`. */
  configFiles: string[]
}

/** The two `docker ps --format` columns that parseComposeFiles reads. */
export const composeFilesFormat = [
  '{{.Label "com.docker.compose.project.working_dir"}}',
  '{{.Label "com.docker.compose.project.config_files"}}',
].join('\t')

/** The Compose files of a container, from its `working_dir` and comma-separated `config_files` labels. */
export function parseComposeFiles(workingDir = '', configFiles = ''): ComposeFiles {
  return {
    workingDir,
    configFiles: configFiles.split(',').filter(Boolean),
  }
}

/** A file that an `include` entry adds to the project. */
interface Include {
  /** The included file, then the files that override it. */
  paths: string[]
  /** The entry's `project_directory`, which the included files' own includes start from. */
  projectDirectory?: string
}

/** What a Compose file contributes, in document order: its services, or the files it includes. */
type Part = { services: string[] } | { includes: Include[] }

/**
 * Compose files larger than this are not read, and their services count as
 * not named. Real ones are much smaller, and parsing a large file takes long.
 */
const maxFileSize = 1024 * 1024

/** Gives the node that an alias refers to, and any other node as it is. */
type Resolver = (node: unknown) => unknown

/**
 * The resolver of a document's aliases. An alias refers to the last node
 * with its anchor before it. One pass over the document finds them all,
 * where Alias.resolve would search the whole document for every alias.
 */
function aliasResolver(document: Document): Resolver {
  const anchors = new Map<string, unknown>()
  const targets = new Map<unknown, unknown>()
  visit(document, {
    Node: (_key, node) => {
      if (isAlias(node))
        targets.set(node, anchors.get(node.source))
      else if (node.anchor !== undefined)
        anchors.set(node.anchor, node)
    },
  })
  return node => isAlias(node)
    ? targets.get(node)
    : node
}

/** The text of a scalar, also behind an alias. */
function text(node: unknown, resolved: Resolver) {
  const value = resolved(node)
  return isScalar(value) && typeof value.value === 'string'
    ? value.value
    : undefined
}

/** The texts of a scalar or of a sequence of scalars. */
function texts(node: unknown, resolved: Resolver) {
  const value = resolved(node)
  const items = isSeq(value)
    ? value.items
    : [value]
  return items.map(item => text(item, resolved)).filter(item => item !== undefined)
}

/**
 * The keys of a mapping in document order. The keys of the mappings that it
 * merges with `<<` take the place of the merge key. Each mapping counts
 * once, so aliases cannot make this grow beyond the size of the file.
 */
function mappingKeys(node: unknown, resolved: Resolver, seen = new Set<unknown>()): string[] {
  const mapping = resolved(node)
  if (!isMap(mapping) || seen.has(mapping))
    return []
  seen.add(mapping)
  return mapping.items.flatMap(({ key, value }) => {
    // With `merge: true`, the parser gives a plain `<<` key a symbol as its value.
    if (isScalar(key) && typeof key.value === 'symbol') {
      const merged = resolved(value)
      const sources = isSeq(merged)
        ? merged.items
        : [merged]
      return sources.flatMap(source => mappingKeys(source, resolved, seen))
    }
    const name = text(key, resolved)
    return name === undefined
      ? []
      : [name]
  })
}

/** An entry of `include`: a path, or a mapping with `path` and `project_directory`. */
function includeEntry(node: unknown, resolved: Resolver): Include | undefined {
  const entry = resolved(node)
  const mapping = isMap(entry)
  const path = mapping
    ? entry.get('path', true)
    : entry
  const paths = texts(path, resolved)
  if (paths.length === 0)
    return undefined
  return {
    paths,
    projectDirectory: mapping
      ? text(entry.get('project_directory', true), resolved)
      : undefined,
  }
}

/** The entries of `include`, which is a sequence. */
function includeEntries(node: unknown, resolved: Resolver) {
  const entries = resolved(node)
  if (!isSeq(entries))
    return []
  return entries.items.map(entry => includeEntry(entry, resolved)).filter(entry => entry !== undefined)
}

/** The services and includes of a Compose document, in the order of its keys. */
function documentParts(document: Document): Part[] {
  const parts: Part[] = []
  if (!isMap(document.contents))
    return parts
  const resolved = aliasResolver(document)
  for (const { key, value } of document.contents.items) {
    const name = text(key, resolved)
    if (name === 'services') {
      parts.push({
        services: mappingKeys(value, resolved),
      })
    }
    if (name === 'include') {
      parts.push({
        includes: includeEntries(value, resolved),
      })
    }
  }
  return parts
}

/**
 * The text of a Compose file, or undefined when it is not a regular file or
 * larger than maxFileSize. Only regular files are opened, because opening a
 * pipe or a device can have effects, such as releasing a writer that waits
 * on the pipe or resetting a board on a serial port. The opened file is
 * checked again, in case it was replaced in between, and the flags keep
 * such a replacement from blocking or becoming the controlling terminal. At
 * most one byte more than the limit is read, also from a file that reports
 * a wrong size, as those in /proc do.
 */
async function readComposeFile(file: string) {
  if (!(await stat(file)).isFile())
    return undefined
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY)
  try {
    if (!(await handle.stat()).isFile())
      return undefined
    // Only the bytes read are used, so the buffer need not be zeroed.
    const buffer = Buffer.allocUnsafe(maxFileSize + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (bytesRead === 0)
        break
      length += bytesRead
    }
    return length > maxFileSize
      ? undefined
      : buffer.toString('utf8', 0, length)
  }
  finally {
    await handle.close()
  }
}

/**
 * The parts of a Compose file and of each YAML document in it. A file that
 * is missing, unreadable, not a regular file, larger than maxFileSize, or
 * not valid YAML contributes nothing. Only keys are read, so the service
 * definitions and their aliases are never expanded.
 */
async function readParts(file: string): Promise<Part[]> {
  try {
    const source = await readComposeFile(file)
    if (source === undefined)
      return []
    // The failsafe schema keeps keys as written, so a service named 1.0 stays
    // `1.0`. Duplicate keys are not looked for: Compose rejects them itself,
    // and the check takes quadratic time.
    const documents = parseAllDocuments(source, { schema: 'failsafe', merge: true, uniqueKeys: false })
    if (documents.some(document => document.errors.length > 0))
      return []
    return documents.flatMap(documentParts)
  }
  catch {
    return []
  }
}

/**
 * Returns a function that lists the services of Compose projects in the
 * order they first appear in the projects' files. It follows `include` as
 * Compose does, except for paths with variables and remote includes, whose
 * services it cannot know. Files it cannot read add no services. It reads
 * each file at most once, so one reader serves a whole command.
 */
export function serviceOrderReader() {
  const files = new Map<string, Promise<Part[]>>()
  const parts = async (file: string) => {
    const known = files.get(file)
    if (known !== undefined)
      return known
    const read = readParts(file)
    files.set(file, read)
    return read
  }
  return async (projects: readonly ComposeFiles[]): Promise<string[]> => {
    const services = new Set<string>()
    const visited = new Set<string>()
    // Compose resolves `include` paths from the directory of the including
    // project: the project directory for the files given with `-f`, and for
    // an included file its entry's `project_directory`, by default the
    // directory of the first included file.
    const addFile = async (file: string, directory: string): Promise<void> => {
      if (visited.has(file))
        return
      visited.add(file)
      for (const part of await parts(file)) {
        if ('services' in part) {
          for (const service of part.services)
            services.add(service)
          continue
        }
        for (const { paths, projectDirectory } of part.includes) {
          const included = paths.map(path => resolve(directory, path))
          const context = projectDirectory === undefined
            ? dirname(included[0])
            : resolve(directory, projectDirectory)
          for (const path of included)
            await addFile(path, context)
        }
      }
    }
    for (const { workingDir, configFiles } of projects) {
      for (const file of configFiles)
        await addFile(resolve(workingDir, file), workingDir)
    }
    return [...services]
  }
}

/**
 * The position of a service in `order`. Services that `order` does not name
 * share the position after the last one.
 */
export function servicePosition(order: readonly string[]) {
  const positions = new Map(order.map((service, index) => [service, index]))
  return (service: string) => positions.get(service) ?? order.length
}
