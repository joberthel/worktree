import { describe, expect, it } from 'vitest'
import { parsePorts, portAddress } from './ports.js'

describe('published ports', () => {
  it('lists a port bound to IPv4 and IPv6 once', () => {
    expect(parsePorts('0.0.0.0:55001->80/tcp, [::]:55001->80/tcp')).toEqual([
      {
        hostIp: '0.0.0.0',
        hostPort: 55001,
        containerPort: 80,
        protocol: 'tcp',
      },
    ])
  })

  it('reads the IPv6 notation of older Docker versions', () => {
    expect(parsePorts(':::55001->80/tcp')).toEqual([
      {
        hostIp: '::',
        hostPort: 55001,
        containerPort: 80,
        protocol: 'tcp',
      },
    ])
  })

  it('leaves out ports that are only exposed', () => {
    expect(parsePorts('9000/tcp, 127.0.0.1:5432->5432/tcp')).toEqual([
      {
        hostIp: '127.0.0.1',
        hostPort: 5432,
        containerPort: 5432,
        protocol: 'tcp',
      },
    ])
  })

  it('expands ranges and sorts by container port', () => {
    expect(parsePorts('0.0.0.0:8001-8002->9001-9002/udp, 0.0.0.0:3000->80/tcp')).toEqual([
      {
        hostIp: '0.0.0.0',
        hostPort: 3000,
        containerPort: 80,
        protocol: 'tcp',
      },
      {
        hostIp: '0.0.0.0',
        hostPort: 8001,
        containerPort: 9001,
        protocol: 'udp',
      },
      {
        hostIp: '0.0.0.0',
        hostPort: 8002,
        containerPort: 9002,
        protocol: 'udp',
      },
    ])
  })

  it('orders ports of one container port by host port, then protocol', () => {
    expect(parsePorts('0.0.0.0:3001->80/udp, 0.0.0.0:3001->80/tcp, 0.0.0.0:3000->80/tcp').map(({ hostPort, protocol }) => `${hostPort}/${protocol}`)).toEqual([
      '3000/tcp',
      '3001/tcp',
      '3001/udp',
    ])
  })

  it('ignores ranges of different lengths and an empty column', () => {
    expect(parsePorts('0.0.0.0:8000-8002->80-81/tcp')).toEqual([])
    expect(parsePorts('')).toEqual([])
  })

  it.each([
    ['0.0.0.0', 'localhost:3000'],
    ['::', 'localhost:3000'],
    ['127.0.0.1', '127.0.0.1:3000'],
    ['::1', '[::1]:3000'],
  ])('addresses a port bound to %s as %s', (hostIp, address) => {
    expect(portAddress({
      hostIp,
      hostPort: 3000,
      containerPort: 80,
      protocol: 'tcp',
    })).toBe(address)
  })
})
