import { randomUUID } from 'node:crypto'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export async function writeAtomicFile(path: string, contents: string) {
  const staging = join(dirname(path), `.wt-${randomUUID()}.tmp`)
  try {
    await writeFile(staging, contents, { mode: 0o600, flag: 'wx' })
    await rename(staging, path)
  }
  catch (error) {
    await unlink(staging).catch(() => undefined)
    throw error
  }
}
