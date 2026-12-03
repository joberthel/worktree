import type { ManageFixture } from './fixture.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WtError } from '../../errors.js'
import { checkUnchanged } from '../manage.js'
import { createFixture, removeFixture } from './fixture.js'

const mocks = {
  git: vi.fn(),
  repositoryInfo: vi.fn(),
  docker: vi.fn(),
  cloneNamedVolumes: vi.fn(),
  resolveSourceVolumes: vi.fn(),
  prepareVolumeCopy: vi.fn(),
  runCompose: vi.fn(),
}

let fixture: ManageFixture

beforeEach(async () => {
  fixture = await createFixture(mocks)
})

afterEach(async () => {
  await removeFixture(fixture)
})

/** Copies `value` with its keys in reverse order. */
function reversed<T extends object>(value: T) {
  return Object.fromEntries(Object.entries(value).reverse()) as T
}

describe('checking that a worktree did not change while waiting', () => {
  it('accepts the same state with its keys in another order', async () => {
    const { state, store } = fixture
    const read = {
      ...state,
      volumes: { db: 'old', cache: 'cache' },
    }
    await store.save(reversed({
      ...read,
      volumes: reversed(read.volumes),
    }))
    await expect(checkUnchanged(store, read)).resolves.toBeUndefined()
    await expect(checkUnchanged(store, reversed(read))).resolves.toBeUndefined()
  })

  it('treats a property set to undefined like an absent one, as saving does', async () => {
    const { state, store } = fixture
    await expect(checkUnchanged(store, { ...state, attachment: undefined, error: undefined })).resolves.toBeUndefined()
  })

  it('reports a changed state', async () => {
    const { state, store } = fixture
    await store.save({
      ...state,
      volumes: { db: 'fresh' },
    })
    const check = checkUnchanged(store, state)
    await expect(check).rejects.toBeInstanceOf(WtError)
    await expect(check).rejects.toMatchObject({
      code: 'changed',
      message: 'Worktree feature changed while waiting. Retry the command.',
    })
    await store.save({ ...state, error: 'Setup failed.' })
    await expect(checkUnchanged(store, { ...state, error: undefined })).rejects.toMatchObject({ code: 'changed' })
  })
})
