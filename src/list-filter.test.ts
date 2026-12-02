import type { FilterableEnvironment } from './list-filter.js'
import { describe, expect, it } from 'vitest'
import { UsageError } from './cli-spec.js'
import { hasListFilter, matchesListFilter, parseListFilter } from './list-filter.js'

function environment(overrides: Partial<FilterableEnvironment> = {}): FilterableEnvironment {
  return {
    name: 'feature/login',
    branch: 'feature/login',
    status: 'ready',
    dockerStatus: 'running',
    ...overrides,
  }
}

describe('parseListFilter', () => {
  it('groups repeated keys', () => {
    expect(parseListFilter(['state=running', 'name=login', 'state=stopped'])).toEqual({
      state: ['running', 'stopped'],
      name: ['login'],
    })
  })

  it('keeps an equals sign inside the value', () => {
    expect(parseListFilter(['branch=a=b'])).toEqual({
      branch: ['a=b'],
    })
  })

  it.each([
    ['login', 'Unknown filter login'],
    ['project=x', 'Unknown filter project=x'],
    ['=x', 'Unknown filter =x'],
    ['name=', 'Filter name= needs a value'],
    ['state=up', 'Unknown state up'],
  ])('rejects %j', (expression, message) => {
    expect(() => parseListFilter([expression])).toThrow(UsageError)
    expect(() => parseListFilter([expression])).toThrow(message)
  })

  it('reports whether any filter is set', () => {
    expect(hasListFilter(parseListFilter([]))).toBe(false)
    expect(hasListFilter(parseListFilter(['name=a']))).toBe(true)
  })
})

describe('matchesListFilter', () => {
  it('matches everything without a filter', () => {
    expect(matchesListFilter(environment(), {})).toBe(true)
  })

  it('matches parts of the name and the branch', () => {
    const item = environment({ name: 'review', branch: 'feature/login' })
    expect(matchesListFilter(item, {
      name: ['view'],
    })).toBe(true)
    expect(matchesListFilter(item, {
      name: ['login'],
    })).toBe(false)
    expect(matchesListFilter(item, {
      branch: ['feature/'],
    })).toBe(true)
    expect(matchesListFilter(environment({ branch: '' }), {
      branch: ['feature'],
    })).toBe(false)
  })

  it('matches the shown state', () => {
    expect(matchesListFilter(environment({ dockerStatus: 'running (2 exited)' }), {
      state: ['running'],
    })).toBe(true)
    expect(matchesListFilter(environment({ dockerStatus: 'stopped' }), {
      state: ['running'],
    })).toBe(false)
    expect(matchesListFilter(environment({ status: 'failed' }), {
      state: ['running'],
    })).toBe(false)
    expect(matchesListFilter(environment({ status: 'failed' }), {
      state: ['failed'],
    })).toBe(true)
    expect(matchesListFilter(environment({ status: undefined, dockerStatus: 'missing' }), {
      state: ['missing'],
    })).toBe(true)
  })

  it('needs one value of every key to match', () => {
    const item = environment({ dockerStatus: 'stopped' })
    expect(matchesListFilter(item, {
      state: ['running', 'stopped'],
    })).toBe(true)
    expect(matchesListFilter(item, {
      state: ['stopped'],
      name: ['login'],
    })).toBe(true)
    expect(matchesListFilter(item, {
      state: ['stopped'],
      name: ['other'],
    })).toBe(false)
  })
})
