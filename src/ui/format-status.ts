import process from 'node:process'

export function formatStatus(message: string, variant: 'success' | 'error' | 'warning' | 'info' | 'plain' = 'plain') {
  const symbol = {
    success: '✓',
    error: '✗',
    warning: '!',
    info: 'ℹ',
    plain: '',
  }[variant]
  const color = {
    success: '\u001B[32m',
    error: '\u001B[31m',
    warning: '\u001B[33m',
    info: '\u001B[36m',
    plain: '',
  }[variant]
  const reset = '\u001B[39m'
  const prefix = symbol.length > 0
    ? `${symbol} `
    : ''
  if (!process.stdout.isTTY || process.env.NO_COLOR !== undefined || color.length === 0)
    return `${prefix}${message}`
  return `${color}${prefix}${message}${reset}`
}
