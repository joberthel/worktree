/** The oldest wt release whose JSON output has everything this extension reads. */
export const minimumWtVersion = '1.4.0'

function numbers(version: string) {
  return version.split('-')[0].split('.').map(part => Number.parseInt(part, 10) || 0)
}

/** Whether `version` is `minimum` or newer. Pre-release suffixes are ignored. */
export function isAtLeast(version: string, minimum: string) {
  const actual = numbers(version)
  const required = numbers(minimum)
  for (let index = 0; index < 3; index++) {
    const difference = (actual.at(index) ?? 0) - (required.at(index) ?? 0)
    if (difference !== 0)
      return difference > 0
  }
  return true
}
