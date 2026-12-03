import type { ComposeFiles } from './service-order.js'
import { run } from '../operations/process.js'
import { docker } from './compose.js'
import { composeFilesFormat, parseComposeFiles, serviceOrderReader, servicePosition } from './service-order.js'

/** Container label that gives a container custom OrbStack domains. */
export const domainsLabel = 'dev.orbstack.domains'

export interface OrbstackNetwork {
  /** Scheme OrbStack serves container domains with, from `network.https`. */
  scheme: 'http' | 'https'
}

/** Where a container can be reached through OrbStack's container domains. */
export interface ContainerAddress {
  /** OrbStack's automatic domain of the container. */
  hostname: string
  /** URLs of the custom domains from the `dev.orbstack.domains` label. */
  urls: string[]
}

/**
 * OrbStack's network settings when the Docker engine is OrbStack, otherwise
 * undefined. HTTPS is OrbStack's default, so it is assumed when `orbctl`
 * cannot answer.
 */
export async function orbstackNetwork(cwd: string): Promise<OrbstackNetwork | undefined> {
  const [system, https] = await Promise.all([
    docker(['info', '--format', '{{.OperatingSystem}}'], cwd).catch(() => ''),
    run('orbctl', ['config', 'get', 'network.https'], cwd, { timeout: 2000 }).catch(() => ''),
  ])
  if (system !== 'OrbStack')
    return undefined
  return {
    scheme: https === 'false'
      ? 'http'
      : 'https',
  }
}

/** Domains of a `dev.orbstack.domains` label. Wildcards are not addresses, so they are left out. */
export function parseDomains(label: string) {
  return label.split(',').map(domain => domain.trim()).filter(domain => domain !== '' && !domain.includes('*'))
}

/**
 * Addresses of a Compose project's containers. A service is reached as
 * `<service>.<project>.orb.local`; a service with several containers falls
 * back to `<container>.orb.local` so each address stays unique.
 */
export function containerAddresses(
  containers: { name: string, service: string, domains: string[] }[],
  project: string,
  { scheme }: OrbstackNetwork,
): ContainerAddress[] {
  const counts = new Map<string, number>()
  for (const { service } of containers)
    counts.set(service, (counts.get(service) ?? 0) + 1)
  return containers.map(({ name, service, domains }) => ({
    hostname: counts.get(service) === 1
      ? `${service}.${project}.orb.local`
      : `${name}.orb.local`,
    urls: domains.map(domain => `${scheme}://${domain}`),
  }))
}

/** A custom domain of a container, with what ranks it as a project's main URL. */
interface Domain {
  domain: string
  /** Position of the domain in its container's label. */
  position: number
  service: string
  files: ComposeFiles
}

/**
 * The main URL of each Compose project: its custom domain closest to the
 * root, so `shop.orb.local` wins over `admin.shop.orb.local`. Among domains
 * of equal depth, the one of the service that comes first in the Compose
 * files wins, then the one listed first in its label. Services the files do
 * not name come after the others. The files are read only when domains of
 * several services tie.
 */
export async function projectUrls(cwd: string): Promise<(project: string) => Promise<string | undefined>> {
  const network = await orbstackNetwork(cwd)
  if (network === undefined)
    return async () => undefined
  const output = await docker([
    'ps',
    '-a',
    '--filter',
    `label=${domainsLabel}`,
    '--format',
    `{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}\t${composeFilesFormat}\t{{.Label "${domainsLabel}"}}`,
  ], cwd)
  const domains = new Map<string, Domain[]>()
  for (const line of output.split('\n').filter(Boolean)) {
    const [project, service = '', workingDir, configFiles, label = ''] = line.split('\t')
    const files = parseComposeFiles(workingDir, configFiles)
    domains.set(project, [
      ...domains.get(project) ?? [],
      ...parseDomains(label).map((domain, position) => ({ domain, position, service, files })),
    ])
  }
  const readServiceOrder = serviceOrderReader()
  const depth = (domain: string) => domain.split('.').length
  return async (project) => {
    const candidates = domains.get(project) ?? []
    const closest = Math.min(...candidates.map(({ domain }) => depth(domain)))
    const tied = candidates.filter(({ domain }) => depth(domain) === closest)
    const order = new Set(tied.map(({ service }) => service)).size > 1
      ? await readServiceOrder(candidates.map(({ files }) => files))
      : []
    const position = servicePosition(order)
    const [main] = tied.sort((a, b) =>
      position(a.service) - position(b.service) || a.position - b.position || a.domain.localeCompare(b.domain))
    return main === undefined
      ? undefined
      : `${network.scheme}://${main.domain}`
  }
}
