import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readlink, rename, rm, symlink, utimes } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { checkInterrupted } from './process.js'

function assertInside(root: string, path: string) {
  const segment = relative(root, path)
  if (segment === '' || segment === '..' || segment.startsWith(`..${sep}`) || isAbsolute(segment))
    throw new Error(`Path escapes worktree: ${path}`)
}

async function assertNoSymlinkPath(root: string, relativePath: string, allowLeafSymlink = false) {
  let current = resolve(root)
  const segments = relativePath.split('/')
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment)
    try {
      if ((await lstat(current)).isSymbolicLink() && !(allowLeafSymlink && index === segments.length - 1))
        throw new Error(`Refusing to access symlink in configured target path: ${current}`)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw error
    }
  }
}

export async function copyConfiguredPaths(sourceRoot: string, targetRoot: string, paths: string[]) {
  for (const entry of paths) {
    checkInterrupted()
    const source = resolve(sourceRoot, entry)
    const target = resolve(targetRoot, entry)
    assertInside(sourceRoot, source)
    assertInside(targetRoot, target)
    await assertNoSymlinkPath(sourceRoot, entry, true)
    await assertNoSymlinkPath(targetRoot, entry, true)
    await lstat(source)
    await mkdir(dirname(target), { recursive: true })
    await replaceEntry(source, target)
  }
}

async function replaceEntry(source: string, target: string) {
  const temporary = await mkdtemp(join(dirname(target), '.wt-copy-'))
  const fresh = join(temporary, 'fresh')
  const previous = join(temporary, 'previous')
  let preserveBackup = false
  try {
    if (!await copyEntry(source, fresh))
      return
    checkInterrupted()
    let backedUp = false
    try {
      await rename(target, previous)
      backedUp = true
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw error
    }
    try {
      await rename(fresh, target)
    }
    catch (error) {
      if (backedUp) {
        preserveBackup = true
        await rename(previous, target)
        preserveBackup = false
      }
      throw error
    }
  }
  finally {
    if (!preserveBackup)
      await rm(temporary, { recursive: true, force: true })
  }
}

async function copyEntry(source: string, target: string): Promise<boolean> {
  const details = await lstat(source).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  })
  if (!details)
    return false
  if (details.isSymbolicLink()) {
    await symlink(await readlink(source), target)
    return true
  }
  if (details.isDirectory()) {
    await mkdir(target, { mode: 0o700 })
    for (const entry of await readdir(source)) {
      checkInterrupted()
      try {
        await copyEntry(join(source, entry), join(target, entry))
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || (error as NodeJS.ErrnoException).path !== join(source, entry))
          throw error
      }
    }
    await chmod(target, details.mode & 0o777)
    await utimes(target, details.atime, details.mtime)
    return true
  }
  if (!details.isFile()) {
    process.stderr.write(`Skipping special file ${source}\n`)
    return false
  }
  await copyFile(source, target)
  await chmod(target, details.mode & 0o777)
  await utimes(target, details.atime, details.mtime)
  return true
}
