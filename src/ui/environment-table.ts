import { colorize } from './format-status.js'

export interface EnvironmentRow {
  name: string
  branch: string
  dockerStatus: string
  status?: string
  projectName: string
  /** Main OrbStack URL of the environment, if it has one. */
  url?: string
}

const states = {
  running: { icon: '●', variant: 'success' },
  stopped: { icon: '○', variant: 'warning' },
} as const
const unknownState = { icon: '!', variant: 'error' } as const

/**
 * Formats managed worktrees as an aligned table. Cells are padded before they
 * are colored so escape sequences never shift the columns. The URL column only
 * appears when at least one environment has a URL.
 */
export function formatEnvironmentTable(items: EnvironmentRow[]) {
  const withUrls = items.some(item => item.url !== undefined)
  const rows = items.map((item) => {
    const status = item.status !== undefined && item.status !== 'ready'
      ? item.status
      : item.dockerStatus
    const state = status in states
      ? states[status as keyof typeof states]
      : unknownState
    return {
      cells: [
        item.name,
        item.branch || '(detached)',
        `${state.icon} ${status}`,
        item.projectName,
        ...(withUrls
          ? [item.url ?? '-']
          : []),
      ],
      variant: state.variant,
    }
  })
  const header = [
    'NAME',
    'BRANCH',
    'STATE',
    'PROJECT',
    ...(withUrls
      ? ['URL']
      : []),
  ]
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map(row => row.cells[column].length)))
  const line = (cells: string[], variant?: 'success' | 'warning' | 'error') => cells.map((cell, column) => {
    const padded = column === cells.length - 1
      ? cell
      : cell.padEnd(widths[column])
    return column === 2 && variant !== undefined
      ? colorize(padded, variant)
      : padded
  }).join('  ')
  return [
    line(header),
    ...rows.map(row => line(row.cells, row.variant)),
  ].join('\n')
}
