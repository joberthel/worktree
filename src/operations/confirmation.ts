export interface ConfirmationRequest {
  /** The question being asked, such as `Remove worktree feature?`. */
  title: string
  /** What the operation touches, shown as an aligned list. */
  details: Array<{ label: string, value: string }>
  /** Consequences worth reading before answering. */
  note: string
  /** Verb for the confirming choice, such as `Remove`. */
  action: string
}

export type ConfirmationHandler = (request: ConfirmationRequest) => Promise<boolean>

export function detailRows(details: ConfirmationRequest['details']) {
  const width = Math.max(0, ...details.map(detail => detail.label.length))
  return details.map(detail => ({
    label: detail.label.padEnd(width),
    value: detail.value,
  }))
}

function formatRequest(request: ConfirmationRequest) {
  return [
    request.title,
    ...detailRows(request.details).map(row => `  ${row.label}  ${row.value}`),
    request.note,
  ]
}

export function formatConfirmation(request: ConfirmationRequest) {
  return [
    ...formatRequest(request),
    `${request.action}? [y/N] `,
  ].join('\n')
}

/** What `--dry-run` prints: the confirmation that would be asked, without the question. */
export function formatDryRun(request: ConfirmationRequest) {
  return [
    ...formatRequest(request),
    'Dry run: nothing was changed.',
  ].join('\n')
}

/** Runs an operation up to its confirmation, declines it, and returns what it asked. */
export async function preview(operation: (ask: ConfirmationHandler) => Promise<boolean>) {
  let request: ConfirmationRequest | undefined
  await operation(async (asked) => {
    request = asked
    return false
  })
  if (request === undefined)
    throw new Error('The operation finished without asking for confirmation.')
  return request
}
