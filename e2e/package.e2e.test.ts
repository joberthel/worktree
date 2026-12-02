import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)

describe('npm package', () => {
  it('contains the built CLI and no test code', async () => {
    // pnpm prints lifecycle script output, such as husky's in prepare, to stdout before the JSON.
    const { stdout } = await execFileAsync('pnpm', [
      'pack',
      '--dry-run',
      '--json',
      '--ignore-scripts',
    ])
    const { files } = JSON.parse(stdout) as { files: { path: string }[] }
    const paths = files.map(file => file.path)
    expect(paths).toContain('dist/cli.js')
    expect(paths.filter(path => /\.test[./]/.test(path))).toEqual([])
  })
})
