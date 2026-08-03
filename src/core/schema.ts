import { zodToJsonSchema } from 'zod-to-json-schema'
import type { z } from 'zod'

export interface JSONSchema {
    type?: string
    properties?: Record<string, unknown>
    required?: string[]
    [key: string]: unknown
}

/** Converts a Zod schema into a plain JSON Schema suitable for a model provider's function/tool spec. */
export function toJsonSchema(schema: z.ZodType, name: string): JSONSchema {
    const converted = zodToJsonSchema(schema, { name, target: 'jsonSchema7' })
    const definitions = (converted as { definitions?: Record<string, JSONSchema> }).definitions
    const resolved = definitions?.[name] ?? (converted as JSONSchema)
    // Strip metadata keys that model providers don't expect in a function schema.
    const { $schema: _schema, ...rest } = resolved as JSONSchema & { $schema?: unknown }
    return rest
}
