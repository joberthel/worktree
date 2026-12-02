import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { exists } from '../manage.js'

describe('checking whether a path exists', () => {
  let base: string

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'wt-manage-exists-'))
  })

  afterEach(async () => {
    await rm(base, { recursive: true, force: true })
  })

  it('reports present and missing paths', async () => {
    const file = join(base, 'file')
    await writeFile(file, '')
    await expect(exists(base)).resolves.toBe(true)
    await expect(exists(file)).resolves.toBe(true)
    await expect(exists(join(base, 'missing'))).resolves.toBe(false)
  })

  it('reports errors other than a missing path', async () => {
    const file = join(base, 'file')
    await writeFile(file, '')
    await expect(exists(join(file, 'child'))).rejects.toMatchObject({ code: 'ENOTDIR' })
  })
})
