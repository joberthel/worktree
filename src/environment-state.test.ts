import { describe, expect, it } from 'vitest'
import { environmentState } from './environment-state.js'

describe('environmentState', () => {
  it.each([
    ['running', 'running'],
    ['running (2 exited)', 'running'],
    ['stopped', 'stopped'],
    ['finished', 'finished'],
    ['missing', 'missing'],
    ['paused', 'unknown'],
  ])('shows the Docker status %s of a ready environment as %s', (dockerStatus, kind) => {
    expect(environmentState('ready', dockerStatus)).toEqual({ label: dockerStatus, kind })
  })

  it.each([undefined, null])('treats a missing setup status (%s) as ready', (status) => {
    expect(environmentState(status, 'stopped')).toEqual({ label: 'stopped', kind: 'stopped' })
  })

  it.each([
    ['creating', 'busy'],
    ['resetting', 'busy'],
    ['removing', 'busy'],
    ['failed', 'failed'],
    ['migrating', 'unknown'],
  ])('shows the setup status %s instead of the Docker status, as %s', (status, kind) => {
    expect(environmentState(status, 'running')).toEqual({ label: status, kind })
  })
})
