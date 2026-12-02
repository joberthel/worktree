import { UsageError } from './cli-spec.js'

/*
 * Filters for `wt ls --filter key=value`, modeled on `docker ps --filter`.
 * Values of the same key match if any of them does, and different keys must
 * all match.
 */

export const filterKeys = ['name', 'branch', 'state'] as const
type FilterKey = typeof filterKeys[number]

/** Values `state=` accepts: the setup states other than `ready`, and the Docker states. */
export const filterStates = [
  'running',
  'stopped',
  'finished',
  'missing',
  'creating',
  'resetting',
  'removing',
  'failed',
] as const

export type ListFilter = Partial<Record<FilterKey, string[]>>

export interface FilterableEnvironment {
  name: string
  branch: string
  status?: string
  dockerStatus: string
}

function isFilterKey(value: string): value is FilterKey {
  return (filterKeys as readonly string[]).includes(value)
}

export function parseListFilter(expressions: readonly string[]): ListFilter {
  const filter: ListFilter = {}
  for (const expression of expressions) {
    const separator = expression.indexOf('=')
    const key = expression.slice(0, separator)
    const value = expression.slice(separator + 1)
    if (separator === -1 || !isFilterKey(key))
      throw new UsageError(`Unknown filter ${expression}. Use ${filterKeys.map(name => `${name}=<value>`).join(', ')}.`)
    if (value === '')
      throw new UsageError(`Filter ${key}= needs a value.`)
    if (key === 'state' && !(filterStates as readonly string[]).includes(value))
      throw new UsageError(`Unknown state ${value}. Use one of ${filterStates.join(', ')}.`)
    const values = filter[key] ?? []
    values.push(value)
    filter[key] = values
  }
  return filter
}

/** The state shown in the STATE column: the setup state until it is ready, then the Docker state without its exited count. */
function displayedState(item: FilterableEnvironment) {
  const status = item.status !== undefined && item.status !== 'ready'
    ? item.status
    : item.dockerStatus
  return status.split(' ')[0]
}

export function matchesListFilter(item: FilterableEnvironment, filter: ListFilter) {
  const tests: Record<FilterKey, (value: string) => boolean> = {
    name: value => item.name.includes(value),
    branch: value => item.branch.includes(value),
    state: value => displayedState(item) === value,
  }
  return filterKeys.every(key => filter[key] === undefined || filter[key].some(tests[key]))
}

export function hasListFilter(filter: ListFilter) {
  return Object.keys(filter).length > 0
}
