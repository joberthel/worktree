import type { JSONSchema } from 'zod/v4/core'
import { z } from 'zod'
import { configSchema, hostKeys } from './schema.js'

export const configSchemaUrl = 'https://unpkg.com/@joberthel/worktree@1/schema/wt.schema.json'

// Sections accept an empty value such as `copy:`, which YAML reads as null.
// The Zod schema allows that through a preprocess step, which JSON Schema cannot express.
function allowEmptySection(zodSchema: z.core.$ZodType, jsonSchema: JSONSchema.BaseSchema) {
  const def = zodSchema._zod.def
  if (def.type !== 'pipe' || !(def as z.core.$ZodPipeDef).in._zod.traits.has('$ZodTransform'))
    return
  const { description, default: fallback, ...section } = jsonSchema
  for (const key of Object.keys(jsonSchema))
    delete jsonSchema[key]
  Object.assign(jsonSchema, {
    description,
    default: fallback,
    anyOf: [
      section,
      { type: 'null' },
    ],
  })
}

export function configJsonSchema(): JSONSchema.BaseSchema {
  const schema = z.toJSONSchema(configSchema, {
    io: 'input',
    override: ({ zodSchema, jsonSchema }) => allowEmptySection(zodSchema, jsonSchema),
  })
  return {
    $schema: schema.$schema,
    $id: configSchemaUrl,
    title: 'wt configuration',
    description: 'Configuration for wt, read from .wt.yml at the root of the source checkout.',
    ...schema,
    not: {
      anyOf: Object.keys(hostKeys).map(key => ({
        required: ['host', key],
      })),
    },
  }
}
