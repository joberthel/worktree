import { run } from '../operations/process.js'
import { docker } from './compose.js'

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

/**
 * The main URL of each Compose project: its custom domain closest to the
 * root, so `shop.orb.local` wins over `admin.shop.orb.local`. Among domains
 * of equal depth, the one listed first in its label wins.
 */
export async function projectUrls(cwd: string): Promise<(project: string) => string | undefined> {
  const network = await orbstackNetwork(cwd)
  if (network === undefined)
    return () => undefined
  const output = await docker([
    'ps',
    '-a',
    '--filter',
    `label=${domainsLabel}`,
    '--format',
    `{{.Label "com.docker.compose.project"}}\t{{.Label "${domainsLabel}"}}`,
  ], cwd)
  const domains = new Map<string, { domain: string, position: number }[]>()
  for (const line of output.split('\n').filter(Boolean)) {
    const [project, label = ''] = line.split('\t')
    domains.set(project, [
      ...domains.get(project) ?? [],
      ...parseDomains(label).map((domain, position) => ({ domain, position })),
    ])
  }
  const depth = (domain: string) => domain.split('.').length
  return (project) => {
    const [main] = [
      ...domains.get(project) ?? [],
    ].sort((a, b) =>
      depth(a.domain) - depth(b.domain) || a.position - b.position || a.domain.localeCompare(b.domain))
    return main === undefined
      ? undefined
      : `${network.scheme}://${main.domain}`
  }
}
