import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseComposeFiles, serviceOrderReader, servicePosition } from './service-order.js'

const fsCalls = vi.hoisted(() => ({
  /** The files that were opened, in order. */
  opened: [] as string[],
  /** The files that were read from, in order. */
  read: [] as string[],
  /** Paths that stat reports as regular files, as if they were replaced after the check. */
  replaced: new Set<string>(),
}))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    stat: async (path: string) => fsCalls.replaced.has(path)
      ? {
          isFile: () => true,
        }
      : fs.stat(path),
    open: async (path: string, flags: number) => {
      fsCalls.opened.push(path)
      const handle = await fs.open(path, flags)
      return {
        stat: async () => handle.stat(),
        read: async (buffer: Uint8Array, offset: number, length: number, position: number) => {
          fsCalls.read.push(path)
          return handle.read(buffer, offset, length, position)
        },
        close: async () => handle.close(),
      }
    },
  }
})

let base: string

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'wt-service-order-')))
  fsCalls.opened.length = 0
  fsCalls.read.length = 0
  fsCalls.replaced.clear()
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

/** Writes a file below the project directory and returns its path. */
async function file(path: string, content: string) {
  const target = join(base, path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content)
  return target
}

/** The labels of a project in the project directory that runs with `files`. */
function project(...files: string[]) {
  return {
    workingDir: base,
    configFiles: files.map(path => join(base, path)),
  }
}

describe('reading the service order', () => {
  it('lists services in order of first appearance across the files', async () => {
    await file('compose.yml', 'services:\n  zeta:\n    image: nginx\n  alpha: {}\n  mid:\n    depends_on: [alpha]\n')
    await file('compose.override.yml', 'services:\n  beta: {}\n  zeta:\n    environment: { A: b }\n')
    await file('wt.compose.yml', 'volumes:\n  "db": !override\n    external: true\n    name: "copy"\n')
    const read = serviceOrderReader()
    expect(await read([
      project('compose.yml', 'compose.override.yml', 'wt.compose.yml'),
    ])).toEqual(['zeta', 'alpha', 'mid', 'beta'])
    expect(await read([])).toEqual([])
  })

  it('adds included services where include stands and resolves its paths from the project directory', async () => {
    await file('docker/compose.yml', 'services:\n  app: {}\ninclude:\n  - mail.yml\n')
    await file('mail.yml', 'services:\n  mail: {}\n')
    await file('docker/mail.yml', 'services:\n  wrong: {}\n')
    await file('compose.yml', 'include:\n  - db/compose.yml\nservices:\n  web: {}\n')
    await file('db/compose.yml', 'include:\n  - cache.yml\nservices:\n  db: {}\n')
    await file('db/cache.yml', 'services:\n  cache: {}\n')
    await file('cache.yml', 'services:\n  wrong: {}\n')
    const read = serviceOrderReader()
    expect(await read([
      project('docker/compose.yml'),
    ])).toEqual(['app', 'mail'])
    expect(await read([
      project('compose.yml'),
    ])).toEqual(['cache', 'db', 'web'])
  })

  it('resolves the includes of an included file from the project_directory of its entry', async () => {
    await file('compose.yml', 'include:\n  - path:\n      - search/compose.yml\n      - search/override.yml\n    project_directory: .\nservices:\n  web: {}\n')
    await file('search/compose.yml', 'include:\n  - nested.yml\nservices:\n  search: {}\n')
    await file('search/override.yml', 'services:\n  search-extra: {}\n')
    await file('nested.yml', 'services:\n  nested: {}\n')
    await file('search/nested.yml', 'services:\n  wrong: {}\n')
    expect(await serviceOrderReader()([
      project('compose.yml'),
    ])).toEqual([
      'nested',
      'search',
      'search-extra',
      'web',
    ])
  })

  it('keeps service names as written and follows merge keys, aliases and further YAML documents', async () => {
    await file('compose.yml', [
      'x-shared: &shared',
      '  shared-b: {}',
      '  shared-a: {}',
      'x-more: &more',
      '  <<: *shared',
      '  more: {}',
      'services:',
      '  "1.0": {}',
      '  10: {}',
      '  <<: [*more, *shared]',
      '  "<<": {}',
      '  true: {}',
      '---',
      'x-second: &second',
      '  second: {}',
      'services: *second',
      '---',
      'services: &self',
      '  self: {}',
      '  <<: *self',
    ].join('\n'))
    expect(await serviceOrderReader()([
      project('compose.yml'),
    ])).toEqual([
      '1.0',
      '10',
      'shared-b',
      'shared-a',
      'more',
      '<<',
      'true',
      'second',
      'self',
    ])
  })

  it('reads files that use many anchors without expanding them', async () => {
    const services = Array.from({ length: 150 }, (_, index) => `  service-${149 - index}:\n    <<: *default\n    logging: *logging\n`)
    await file('compose.yml', `x-logging: &logging\n  driver: local\nx-default: &default\n  restart: always\n  logging: *logging\nservices:\n${services.join('')}`)
    const order = await serviceOrderReader()([
      project('compose.yml'),
    ])
    expect(order).toHaveLength(150)
    expect(order.slice(0, 2)).toEqual(['service-149', 'service-148'])
  })

  it('reads a file with tens of thousands of services quickly', async () => {
    // Checking for duplicate keys would take about a minute here, longer than the test may run.
    const services = Array.from({ length: 80_000 }, (_, index) => `  s${index}: {}\n`)
    await file('compose.yml', `services:\n${services.join('')}`)
    const order = await serviceOrderReader()([
      project('compose.yml'),
    ])
    expect(order).toHaveLength(80_000)
    expect(order.at(-1)).toBe('s79999')
  })

  it('resolves tens of thousands of aliases quickly', async () => {
    // Alias.resolve searches the whole document per alias, which would take minutes here.
    const aliases = Array.from({ length: 50_000 }).fill('*shared').join(', ')
    await file('compose.yml', `x-shared: &shared\n  shared: {}\nservices:\n  <<: [${aliases}]\n  web: {}\n`)
    expect(await serviceOrderReader()([
      project('compose.yml'),
    ])).toEqual(['shared', 'web'])
  })

  it('reads files of up to 1 MiB', async () => {
    const content = (service: string, size: number) => {
      const start = `services:\n  ${service}: {}\n# `
      return `${start}${'x'.repeat(size - start.length)}`
    }
    await file('limit.yml', content('limit', 1024 * 1024))
    await file('over.yml', content('over', 1024 * 1024 + 1))
    expect(await serviceOrderReader()([
      project('over.yml', 'limit.yml'),
    ])).toEqual(['limit'])
  })

  it('does not count the services of a file that extends refers to', async () => {
    await file('compose.yml', 'services:\n  web:\n    extends:\n      file: base.yml\n      service: base\n')
    await file('base.yml', 'services:\n  base: {}\n  other: {}\n')
    expect(await serviceOrderReader()([
      project('compose.yml'),
    ])).toEqual(['web'])
    expect(fsCalls.opened).toEqual([
      join(base, 'compose.yml'),
    ])
  })

  it('skips files it cannot read or parse and entries it does not understand', async () => {
    await file('compose.yml', [
      'include:',
      '  - [a, list]',
      '  - project_directory: .',
      '  - path: [{ a: mapping }, included.yml]',
      '  - missing.yml',
      '  - folder',
      '  - https://example.com/compose.yml',
      'services:',
      '  ? [complex, key]',
      '  : {}',
      '  web: {}',
    ].join('\n'))
    await file('included.yml', 'services:\n  included: {}\n')
    await mkdir(join(base, 'folder'))
    await file('broken.yml', 'services:\n  broken: [\n')
    await file('duplicate.yml', 'services:\n  duplicate: {}\n  duplicate: {}\n')
    await file('list.yml', '- services\n')
    await file('wrong-types.yml', 'include:\n  path: other.yml\nservices:\n  - listed\n')
    await file('empty.yml', '')
    await file('last.yml', 'services:\n  last: {}\n')
    const files = [
      'compose.yml',
      'broken.yml',
      'duplicate.yml',
      'list.yml',
      'wrong-types.yml',
      'empty.yml',
      'last.yml',
    ]
    // Compose rejects duplicate keys itself, so wt does not look for them.
    expect(await serviceOrderReader()([
      project(...files),
    ])).toEqual(['included', 'web', 'duplicate', 'last'])
  })

  it('does not open pipes, which could release a waiting writer', async () => {
    const pipe = join(base, 'pipe.yml')
    await promisify(execFile)('mkfifo', [pipe])
    await file('compose.yml', 'services:\n  web: {}\n')
    expect(await serviceOrderReader()([
      project('pipe.yml', 'compose.yml'),
    ])).toEqual(['web'])
    expect(fsCalls.opened).not.toContain(pipe)
  })

  it('does not read a file that is no longer a regular file once it is opened', async () => {
    const replaced = join(base, 'replaced.yml')
    await mkdir(replaced)
    fsCalls.replaced.add(replaced)
    await file('compose.yml', 'services:\n  web: {}\n')
    expect(await serviceOrderReader()([
      project('replaced.yml', 'compose.yml'),
    ])).toEqual(['web'])
    expect(fsCalls.opened).toContain(replaced)
    expect(fsCalls.read).not.toContain(replaced)
  })

  it('falls back to no order for files that are gone or have Windows paths', async () => {
    const read = serviceOrderReader()
    expect(await read([
      project('gone.yml'),
    ])).toEqual([])
    expect(await read([
      parseComposeFiles('C:\\app', 'C:\\app\\compose.yaml,C:\\app\\compose.override.yaml'),
    ])).toEqual([])
  })

  it('reads each file once per reader, also for concurrent lookups', async () => {
    const main = await file('compose.yml', 'include:\n  - shared.yml\nservices:\n  web: {}\n')
    const shared = await file('shared.yml', 'services:\n  shared: {}\n')
    const other = await file('other.yml', 'include:\n  - shared.yml\nservices:\n  other: {}\n')
    const read = serviceOrderReader()
    expect(await Promise.all([
      read([
        project('compose.yml'),
        project('compose.yml'),
      ]),
      read([
        project('other.yml', 'compose.yml'),
      ]),
    ])).toEqual([
      ['shared', 'web'],
      ['shared', 'other', 'web'],
    ])
    expect(await read([
      project('compose.yml'),
    ])).toEqual(['shared', 'web'])
    expect([...fsCalls.opened].sort()).toEqual([main, other, shared])
    expect(await serviceOrderReader()([
      project('compose.yml'),
    ])).toEqual(['shared', 'web'])
    expect(fsCalls.opened).toHaveLength(5)
  })

  it('stops at include cycles', async () => {
    await file('a.yml', 'include:\n  - b.yml\nservices:\n  a: {}\n')
    await file('b.yml', 'include:\n  - a.yml\nservices:\n  b: {}\n')
    expect(await serviceOrderReader()([
      project('a.yml'),
    ])).toEqual(['b', 'a'])
  })
})

describe('container labels', () => {
  it('reads the project directory and the comma-separated files', () => {
    expect(parseComposeFiles('/app', '/app/compose.yml,/app/compose.override.yml')).toEqual({
      workingDir: '/app',
      configFiles: ['/app/compose.yml', '/app/compose.override.yml'],
    })
    expect(parseComposeFiles()).toEqual({ workingDir: '', configFiles: [] })
  })
})

describe('service positions', () => {
  it('puts services the order does not name after the last one', () => {
    const position = servicePosition(['web', 'db'])
    expect(['web', 'db', 'unknown', 'other'].map(position)).toEqual([0, 1, 2, 2])
  })
})
