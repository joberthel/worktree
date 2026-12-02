/** A container port published on the host, as `docker ps` reports it. */
export interface PublishedPort {
  /** Host address the port is bound to, such as `0.0.0.0`, `::` or `127.0.0.1`. */
  hostIp: string
  hostPort: number
  containerPort: number
  /** `tcp`, `udp` or `sctp`. */
  protocol: string
}

const publishedPattern = /^(.*):(\d+)(?:-(\d+))?->(\d+)(?:-(\d+))?\/(\w+)$/

/**
 * Parses the `{{.Ports}}` column of `docker ps`, such as
 * `0.0.0.0:55001->80/tcp, [::]:55001->80/tcp, 9000/tcp`. Ports that are only
 * exposed are left out, ranges are expanded, and a port bound to both IPv4 and
 * IPv6 is listed once.
 */
export function parsePorts(value: string): PublishedPort[] {
  const ports = new Map<string, PublishedPort>()
  for (const entry of value.split(',')) {
    const match = publishedPattern.exec(entry.trim())
    if (match === null)
      continue
    const [, ip, hostStart, hostEnd = hostStart, containerStart, containerEnd = containerStart, protocol] = match
    const hostIp = ip.replace(/^\[(.*)\]$/, '$1')
    const count = Number(hostEnd) - Number(hostStart)
    if (count !== Number(containerEnd) - Number(containerStart))
      continue
    for (let offset = 0; offset <= count; offset++) {
      const port = {
        hostIp,
        hostPort: Number(hostStart) + offset,
        containerPort: Number(containerStart) + offset,
        protocol,
      }
      const key = `${port.hostPort}:${port.containerPort}/${protocol}`
      if (!ports.has(key))
        ports.set(key, port)
    }
  }
  return [
    ...ports.values(),
  ].sort((a, b) => a.containerPort - b.containerPort || a.hostPort - b.hostPort || a.protocol.localeCompare(b.protocol))
}

const wildcards = new Set(['0.0.0.0', '::', ''])

/** Where to reach a published port from the host, such as `localhost:55001`. */
export function portAddress({ hostIp, hostPort }: PublishedPort) {
  if (wildcards.has(hostIp))
    return `localhost:${hostPort}`
  return hostIp.includes(':')
    ? `[${hostIp}]:${hostPort}`
    : `${hostIp}:${hostPort}`
}
