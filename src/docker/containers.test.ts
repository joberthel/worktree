import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseContainers, projectContainers } from './containers.js'

const mocks = vi.hoisted(() => ({
  docker: vi.fn(),
}))
vi.mock('./compose.js', () => ({ docker: mocks.docker }))

interface Labels {
  service?: string
  number?: string
  oneOff?: string
  workingDir?: string
  configFiles?: string
  domains?: string
  ports?: string
  state?: string
  status?: string
}

/** A row of `docker ps` in the format that parseContainers reads. */
function container(name: string, labels: Labels = {}) {
  const {
    service = '',
    number = '',
    oneOff = 'False',
    workingDir = '',
    configFiles = '',
    domains = '',
    ports = '',
    state = 'running',
    status = 'Up 1 second',
  } = labels
  return [
    name,
    service,
    number,
    oneOff,
    workingDir,
    configFiles,
    domains,
    ports,
    state,
    status,
  ].join('\t')
}

let base: string

beforeEach(async () => {
  vi.resetAllMocks()
  base = await realpath(await mkdtemp(join(tmpdir(), 'wt-containers-')))
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

describe('parsing containers', () => {
  it('reads the labels that order the containers and fills in missing fields', () => {
    expect(parseContainers([
      container('p-web-2', {
        service: 'web',
        number: '2',
        workingDir: '/app',
        configFiles: '/app/compose.yml,/app/compose.override.yml',
        domains: 'web.orb.local',
        ports: '0.0.0.0:55000->80/tcp, [::]:55000->80/tcp',
      }),
      'bare',
      container('p-web-run-1a2b3c', {
        service: 'web',
        oneOff: 'True',
        state: 'exited',
        status: 'Exited (0)\tlong ago',
      }),
      '',
    ].join('\n'))).toEqual([
      {
        container: {
          name: 'p-web-2',
          service: 'web',
          number: 2,
          oneOff: false,
          state: 'running',
          status: 'Up 1 second',
          domains: ['web.orb.local'],
          ports: [
            {
              hostIp: '0.0.0.0',
              hostPort: 55000,
              containerPort: 80,
              protocol: 'tcp',
            },
          ],
        },
        files: {
          workingDir: '/app',
          configFiles: ['/app/compose.yml', '/app/compose.override.yml'],
        },
      },
      {
        container: {
          name: 'bare',
          service: 'bare',
          number: undefined,
          oneOff: false,
          state: '',
          status: '',
          domains: [],
          ports: [],
        },
        files: { workingDir: '', configFiles: [] },
      },
      {
        container: {
          name: 'p-web-run-1a2b3c',
          service: 'web',
          number: undefined,
          oneOff: true,
          state: 'exited',
          status: 'Exited (0)\tlong ago',
          domains: [],
          ports: [],
        },
        files: { workingDir: '', configFiles: [] },
      },
    ])
  })
})

describe('listing the containers of a project', () => {
  it('lists them in the order of their services in the Compose files', async () => {
    await writeFile(join(base, 'compose.yml'), 'services:\n  web: {}\n  db: {}\n  worker: {}\n')
    await writeFile(join(base, 'compose.override.yml'), 'services:\n  mail: {}\n  web:\n    environment: { A: b }\n')
    const labels = { workingDir: base, configFiles: `${join(base, 'compose.yml')},${join(base, 'compose.override.yml')}` }
    mocks.docker.mockResolvedValue([
      container('p-worker-10', { ...labels, service: 'worker', number: '10' }),
      container('p-mail-1', { ...labels, service: 'mail', number: '1' }),
      container('p-worker-run-ffffff', { ...labels, service: 'worker', oneOff: 'True' }),
      container('p-db-1', { ...labels, service: 'db', number: '1' }),
      container('p-worker-2', { ...labels, service: 'worker', number: '2' }),
      container('loose'),
      container('p-web-1', { ...labels, service: 'web', number: '1' }),
      container('p-worker-run-0a1b2c', { ...labels, service: 'worker', oneOff: 'True' }),
      container('p-worker-1', { ...labels, service: 'worker', number: '1' }),
      container('p-orphan-1', { ...labels, service: 'orphan', number: '1' }),
      container('p-adminer-1', { ...labels, service: 'adminer', number: '1' }),
    ].join('\n'))
    const containers = await projectContainers('p', '/repo')
    expect(mocks.docker).toHaveBeenCalledWith([
      'ps',
      '-a',
      '--filter',
      'label=com.docker.compose.project=p',
      '--format',
      expect.stringContaining('{{.Label "com.docker.compose.project.config_files"}}'),
    ], '/repo')
    expect(containers.map(({ name }) => name)).toEqual([
      'p-web-1',
      'p-db-1',
      'p-worker-1',
      'p-worker-2',
      'p-worker-10',
      'p-worker-run-0a1b2c',
      'p-worker-run-ffffff',
      'p-mail-1',
      'p-adminer-1',
      'loose',
      'p-orphan-1',
    ])
    expect(containers[0]).toEqual({
      name: 'p-web-1',
      service: 'web',
      number: 1,
      oneOff: false,
      state: 'running',
      status: 'Up 1 second',
      domains: [],
      ports: [],
    })
  })

  it('lists them alphabetically by service when the Compose files are gone', async () => {
    const labels = {
      workingDir: base,
      configFiles: join(base, 'gone.yml'),
    }
    mocks.docker.mockResolvedValue([
      container('p-web-1', { ...labels, service: 'web', number: '1' }),
      container('p-db-1', { ...labels, service: 'db', number: '1' }),
      container('p-api-1', { ...labels, service: 'api', number: '1' }),
    ].join('\n'))
    expect((await projectContainers('p', '/repo')).map(({ service }) => service)).toEqual(['api', 'db', 'web'])
  })
})
