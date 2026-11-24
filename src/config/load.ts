import type { WtConfig } from './schema.js'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { parseConfig } from './schema.js'

export async function loadConfig(root: string): Promise<WtConfig> {
  const path = `${root}/.wt.yml`
  let source: string
  try {
    source = await readFile(path, 'utf8')
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return parseConfig({})
    throw error
  }
  let input: unknown
  try {
    input = parse(source, { uniqueKeys: true, strict: true })
  }
  catch (error) {
    throw new Error(`${path}: invalid YAML syntax: ${(error as Error).message}`)
  }
  try {
    return parseConfig(input)
  }
  catch (error) {
    throw new Error(`${path}: ${(error as Error).message}`)
  }
}
