import process from 'node:process'

type Variant = 'success' | 'error' | 'warning' | 'info' | 'plain'

/** Colors text for a terminal without changing its visible width. */
export function colorize(text: string, variant: Variant, stream: { isTTY?: boolean } = process.stdout) {
  const color = {
    success: '\u001B[32m',
    error: '\u001B[31m',
    warning: '\u001B[33m',
    info: '\u001B[36m',
    plain: '',
  }[variant]
  if (!stream.isTTY || Boolean(process.env.NO_COLOR) || color.length === 0)
    return text
  return `${color}${text}\u001B[39m`
}

export function formatStatus(message: string, variant: Variant = 'plain') {
  const symbol = {
    success: '✓',
    error: '✗',
    warning: '!',
    info: 'ℹ',
    plain: '',
  }[variant]
  const prefix = symbol.length > 0
    ? `${symbol} `
    : ''
  return colorize(`${prefix}${message}`, variant, variant === 'error'
    ? process.stderr
    : process.stdout)
}
