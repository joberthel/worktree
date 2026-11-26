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
  dockerStatus: string
  projectName: string
}

export interface InspectedEnvironment {
  name: string
  branch: string
  path: string
  status?: string
  projectName: string
  error?: string
  host?: { name: string, path: string }
  containers: string[]
  volumes: Record<string, string>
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
    dockerStatus: item.dockerStatus,
    projectName: missing(item.projectName),
  }))
}

export function environmentInfoJson(state: InspectedEnvironment) {
  return {
    name: state.name,
    branch: missing(state.branch),
    path: state.path,
    status: missing(state.status),
    projectName: missing(state.projectName),
    error: missing(state.error),
    host: state.host === undefined
      ? null
      : {
          name: state.host.name,
          path: missing(state.host.path),
        },
    containers: state.containers.map((line) => {
      const [name, ...status] = line.split('\t')
      return {
        name,
        status: status.join('\t'),
      }
    }),
    volumes: state.volumes,
  }
}

export function formatJson(value: unknown) {
  return JSON.stringify(value, null, 2)
}
