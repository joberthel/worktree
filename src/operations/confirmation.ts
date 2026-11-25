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

export function formatConfirmation(request: ConfirmationRequest) {
  return [
    request.title,
    ...detailRows(request.details).map(row => `  ${row.label}  ${row.value}`),
    request.note,
    `${request.action}? [y/N] `,
  ].join('\n')
}
