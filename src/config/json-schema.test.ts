import { describe, expect, it } from 'vitest'
import { configJsonSchema, configSchemaUrl } from './json-schema.js'

describe('configuration JSON Schema', () => {
  it('matches the published schema file', async () => {
    // Regenerate with `pnpm schema` after changing the configuration schema.
    await expect(`${JSON.stringify(configJsonSchema(), null, 2)}\n`).toMatchFileSnapshot('../../schema/wt.schema.json')
  })

  it('identifies itself by the published URL', () => {
    expect(configJsonSchema()).toMatchObject({ $id: configSchemaUrl })
  })

  it('accepts empty sections that YAML reads as null', () => {
    const { properties } = configJsonSchema() as { properties: Record<string, { anyOf?: unknown[] }> }
    for (const section of [
      'worktrees',
      'copy',
      'volumes',
      'hooks',
    ])
      expect(properties[section]?.anyOf).toContainEqual({ type: 'null' })
    expect(properties.host?.anyOf).toBeUndefined()
  })

  it('rejects host combined with worktrees or volumes', () => {
    expect(configJsonSchema().not).toEqual({
      anyOf: [
        {
          required: ['host', 'worktrees'],
        },
        {
          required: ['host', 'volumes'],
        },
      ],
    })
  })
})
