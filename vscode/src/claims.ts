import type * as vscode from 'vscode'
import { createHash } from 'node:crypto'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Markers older than this are removed. It is far longer than any window waits to show a notification. */
export const markerLifetime = 24 * 60 * 60 * 1000

/** The cleanup runs at most this often. */
export const cleanupInterval = 60 * 60 * 1000

/**
 * Marker files that the windows of VS Code share in the global storage of
 * the extension, so that exactly one of them shows a notification. A window
 * claims a notification by creating its marker with the exclusive flag,
 * which fails in every other window. The file name is a hash of the claim,
 * so it holds no character that a file system refuses, such as the `:` of a
 * time on Windows.
 */
export class Claims {
  private cleaned = Number.NEGATIVE_INFINITY

  constructor(
    private readonly directory: string,
    private readonly log: Pick<vscode.LogOutputChannel, 'warn'>,
  ) {}

  /**
   * Whether this window has claimed `id` first. When the marker cannot be
   * written at all, the window shows the notification anyway, because a
   * notification twice is better than none.
   */
  async claim(id: string): Promise<boolean> {
    const name = createHash('sha256').update(id).digest('hex')
    let claimed = true
    try {
      await mkdir(this.directory, { recursive: true })
      await writeFile(join(this.directory, name), '', { flag: 'wx' })
    }
    catch (error) {
      claimed = (error as NodeJS.ErrnoException).code !== 'EEXIST'
      if (claimed)
        this.log.warn(`Could not claim a notification in ${this.directory}: ${(error as Error).message}`)
    }
    await this.cleanup()
    return claimed
  }

  /** Removes the markers older than `markerLifetime`, at most once per `cleanupInterval`. */
  async cleanup() {
    const now = Date.now()
    if (now - this.cleaned < cleanupInterval)
      return
    this.cleaned = now
    const names = await readdir(this.directory).catch(() => [])
    await Promise.all(names.map(async (name) => {
      const path = join(this.directory, name)
      const { mtimeMs } = await stat(path).catch(() => ({ mtimeMs: now }))
      if (now - mtimeMs > markerLifetime) {
        await rm(path, { force: true }).catch((error: unknown) => {
          this.log.warn(`Could not remove the old marker ${path}: ${(error as Error).message}`)
        })
      }
    }))
  }
}
