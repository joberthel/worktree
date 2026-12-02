import type { WtConfig } from './schema.js'
import { access, readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { WtError } from '../errors.js'
import { parseConfig } from './schema.js'

export async function configPath(root: string, fallback: string) {
  for (const directory of new Set([root, fallback])) {
    const path = `${directory}/.wt.yml`
    try {
      await access(path)
      return path
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw error
    }
  }
}

export async function loadConfig(root: string, path?: string | null): Promise<WtConfig> {
  if (path === null)
    return parseConfig({})
  const file = path ?? `${root}/.wt.yml`
  let source: string
  try {
    source = await readFile(file, 'utf8')
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (path === undefined)
        return parseConfig({})
      throw new WtError('invalid_config', `Configuration file ${file} is missing. Restore it before retrying.`, { cause: error })
    }
    throw error
  }
  let input: unknown
  try {
    input = parse(source, { uniqueKeys: true, strict: true })
  }
  catch (error) {
    throw new WtError('invalid_config', `${file}: invalid YAML syntax: ${(error as Error).message}`)
  }
  try {
    return parseConfig(input)
  }
  catch (error) {
    throw new WtError('invalid_config', `${file}: ${(error as Error).message}`)
  }
}
