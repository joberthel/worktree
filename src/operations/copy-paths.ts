import { chmod, copyFile, lstat, mkdir, readdir, readlink, rm, symlink, utimes } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'

function assertInside(root: string, path: string) {
  const relative = resolve(path).slice(resolve(root).length)
  if (resolve(path) !== resolve(root) && !relative.startsWith(sep))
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

export async function copyConfiguredPaths(sourceRoot: string, targetRoot: string, paths: string[], replace = false) {
  for (const relative of paths) {
    const source = resolve(sourceRoot, relative)
    const target = resolve(targetRoot, relative)
    assertInside(sourceRoot, source)
    assertInside(targetRoot, target)
    await assertNoSymlinkPath(sourceRoot, relative, true)
    await assertNoSymlinkPath(targetRoot, relative, true)
    await lstat(source)
    if (replace) {
      await mkdir(dirname(target), { recursive: true })
      await rm(target, { recursive: true, force: true })
    }
    else {
      await mkdir(dirname(target), { recursive: true })
    }
    await copyEntry(source, target)
  }
}

async function copyEntry(source: string, target: string): Promise<void> {
  const details = await lstat(source)
  if (details.isSymbolicLink()) {
    await symlink(await readlink(source), target)
    return
  }
  if (details.isDirectory()) {
    await mkdir(target, { mode: details.mode })
    for (const entry of await readdir(source))
      await copyEntry(join(source, entry), join(target, entry))
    await chmod(target, details.mode & 0o777)
    await utimes(target, details.atime, details.mtime)
    return
  }
  await copyFile(source, target)
  await chmod(target, details.mode & 0o777)
  await utimes(target, details.atime, details.mtime)
}
