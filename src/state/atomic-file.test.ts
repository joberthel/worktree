import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { writeAtomicFile } from './atomic-file.js'

it('cleans staging if replacement fails and preserves the original entry', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wt-atomic-'))
  try {
    const existing = join(directory, 'existing')
    await mkdir(existing)
    await writeFile(join(existing, 'data'), 'original')
    await expect(writeAtomicFile(existing, 'new')).rejects.toThrow()
    expect(await readFile(join(existing, 'data'), 'utf8')).toBe('original')
    expect(await readdir(directory)).toEqual(['existing'])
  }
  finally {
    await rm(directory, { recursive: true, force: true })
  }
})
