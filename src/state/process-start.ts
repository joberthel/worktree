import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { run } from '../operations/process.js'

/**
 * When the process `pid` started, as the operating system records it, or
 * `undefined` when it does not run or cannot be inspected. The value stays
 * the same while the process runs, even when the clock is changed, and
 * differs for a later process that reuses the PID.
 */
export async function processStart(pid: number, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  if (platform === 'linux') {
    // Field 22 counts clock ticks from boot to the start. The command name in
    // field 2 is in parentheses and may contain spaces and parentheses itself.
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] || undefined
  }
  // ps prints the start time the kernel recorded. UTC and the C locale keep
  // the output the same for every caller.
  const started = await run('ps', [
    '-o',
    'lstart=',
    '-p',
    String(pid),
  ], '/', {
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' },
    timeout: 5000,
  }).catch(() => '')
  return started || undefined
}
