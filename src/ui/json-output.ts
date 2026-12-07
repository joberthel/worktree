import type { HostWorktree, NestedWorktree } from '../operations/manage.js'
import type { EnvironmentInfo } from './environment-info.js'
import { portAddress } from '../docker/ports.js'

/*
 * Machine-readable output for `--format json`. Each function maps internal
 * state to a stable shape: absent values are `null` and internal fields of
 * the state file are left out.
 */

export interface ListedEnvironment {
  name: string
  branch: string
  path?: string
  status?: string
  step?: string | null
  startedAt?: string
  dockerStatus: string
  projectName: string
  url?: string
  host?: HostWorktree
  nested?: NestedWorktree
}

function hostJson(host: HostWorktree | undefined) {
  return host === undefined
    ? null
    : {
        name: host.name,
        path: missing(host.path),
        repository: host.repository,
        gitCommonDir: host.gitCommonDir,
      }
}

function nestedJson(nested: NestedWorktree | undefined) {
  return nested === undefined
    ? null
    : {
        repository: nested.repository,
        gitCommonDir: nested.gitCommonDir,
        name: nested.name,
        path: nested.path,
      }
}

function missing(value: string | undefined) {
  return value === undefined || value === '' || value === '-'
    ? null
    : value
}

export function environmentListJson(items: ListedEnvironment[]) {
  return items.map(item => ({
    name: item.name,
    branch: missing(item.branch),
    path: missing(item.path),
    status: missing(item.status),
    step: item.step ?? null,
    startedAt: item.startedAt ?? null,
    dockerStatus: item.dockerStatus,
    projectName: missing(item.projectName),
    url: item.url ?? null,
    host: hostJson(item.host),
    nested: nestedJson(item.nested),
  }))
}

export function environmentInfoJson(info: EnvironmentInfo) {
  return {
    name: info.name,
    branch: missing(info.branch),
    path: info.path,
    status: missing(info.status),
    step: info.step ?? null,
    startedAt: info.startedAt ?? null,
    projectName: missing(info.projectName),
    error: missing(info.error),
    host: hostJson(info.host),
    nested: nestedJson(info.nested),
    containers: info.containers.map(({ name, service, number, oneOff, state, status, address, ports }) => ({
      name,
      service,
      // `--index` cannot reach a one-off container, whatever its labels say.
      number: oneOff
        ? null
        : number ?? null,
      oneOff,
      state,
      status,
      hostname: address?.hostname ?? null,
      urls: address?.urls ?? [],
      ports: ports.map(port => ({
        ...port,
        address: portAddress(port),
      })),
    })),
    volumes: info.volumes,
  }
}

export function formatJson(value: unknown) {
  return JSON.stringify(value, null, 2)
}
