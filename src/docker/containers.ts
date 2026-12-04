import type { ContainerAddress } from './orbstack.js'
import type { PublishedPort } from './ports.js'
import type { ComposeFiles } from './service-order.js'
import { docker } from './compose.js'
import { domainsLabel, parseDomains } from './orbstack.js'
import { parsePorts } from './ports.js'
import { composeFilesFormat, parseComposeFiles, serviceOrderReader, servicePosition } from './service-order.js'

/** A container of an environment's Compose project, as `docker ps` reports it. */
export interface ContainerInfo {
  name: string
  /** Compose service name, or the container name when the label is missing. */
  service: string
  /**
   * Number of the container within its service, from
   * `com.docker.compose.container-number`, as `docker compose exec --index`
   * and `logs --index` take it. One-off containers have none.
   */
  number?: number
  /** Whether `docker compose run` created the container, from `com.docker.compose.oneoff`. */
  oneOff: boolean
  /** Docker state such as `running`, `exited`, `created` or `restarting`. */
  state: string
  /** Human-readable status such as `Up 2 hours (healthy)`. */
  status: string
  /** Custom domains from the `dev.orbstack.domains` label. */
  domains: string[]
  /** Ports published on the host. */
  ports: PublishedPort[]
  /** OrbStack addresses of the container, only when Docker runs on OrbStack. */
  address?: ContainerAddress
}

/** A container with the Compose files that decide its place in the list. */
export interface ContainerRow {
  container: ContainerInfo
  /** The Compose files the container was created from. */
  files: ComposeFiles
}

/** The `docker ps --format` columns that parseContainers reads. */
const containerFormat = [
  '{{.Names}}',
  '{{.Label "com.docker.compose.service"}}',
  '{{.Label "com.docker.compose.container-number"}}',
  '{{.Label "com.docker.compose.oneoff"}}',
  composeFilesFormat,
  `{{.Label "${domainsLabel}"}}`,
  '{{.Ports}}',
  '{{.State}}',
  '{{.Status}}',
].join('\t')

export function parseContainers(output: string): ContainerRow[] {
  return output.split('\n').filter(Boolean).map((line) => {
    const [name, service, number = '', oneOff = '', workingDir, configFiles, domains = '', ports = '', state, ...status] = line.split('\t')
    return {
      container: {
        name,
        service: service || name,
        number: /^\d+$/.test(number)
          ? Number(number)
          : undefined,
        oneOff: oneOff.toLowerCase() === 'true',
        state: state ?? '',
        status: status.join('\t'),
        domains: parseDomains(domains),
        ports: parsePorts(ports),
      },
      files: parseComposeFiles(workingDir, configFiles),
    }
  })
}

/**
 * Orders containers by the position of their service in `services`, the
 * order of the Compose files. Services that `services` does not name come
 * last, alphabetically. The containers of a service come in container number
 * order, then the one-off containers of `docker compose run`.
 */
function sortContainers(rows: readonly ContainerRow[], services: readonly string[]): ContainerInfo[] {
  const position = servicePosition(services)
  const number = ({ container }: ContainerRow) => container.number ?? Number.MAX_SAFE_INTEGER
  return [...rows].sort((a, b) =>
    position(a.container.service) - position(b.container.service)
    || a.container.service.localeCompare(b.container.service)
    || Number(a.container.oneOff) - Number(b.container.oneOff)
    || number(a) - number(b)
    || a.container.name.localeCompare(b.container.name)).map(({ container }) => container)
}

/**
 * The containers of a Compose project in the order of its services in the
 * Compose files that its containers were created from.
 */
export async function projectContainers(project: string, cwd: string) {
  const rows = parseContainers(await docker([
    'ps',
    '-a',
    '--filter',
    `label=com.docker.compose.project=${project}`,
    '--format',
    containerFormat,
  ], cwd))
  const readServiceOrder = serviceOrderReader()
  return sortContainers(rows, await readServiceOrder(rows.map(({ files }) => files)))
}
