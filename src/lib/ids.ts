import { z } from 'zod'

/**
 * A row id from a URL, form or action. Postgres throws on a malformed uuid
 * rather than finding nothing, which turns a mistyped link into a 500, so ids
 * are checked against this before they reach a query.
 *
 * z.guid() checks the shape Postgres stores. z.uuid() also requires an RFC
 * version and variant digit, which Postgres does not, so seeded or imported
 * rows would look like they don't exist.
 */
export function idSchema(message = 'Invalid identifier') {
  return z.guid(message)
}

const anyId = idSchema()

export function isUuid(value: unknown): value is string {
  return anyId.safeParse(value).success
}

/**
 * An id in a schema the model reads (a Kavi tool's input or result).
 * Checked as isUuid checks it, as a refinement: a format check would put
 * the uuid pattern, about 180 characters, into the JSON schema of every id
 * field of every tool, which the model reads on every step.
 */
export function modelIdSchema() {
  return z
    .string()
    .refine(isUuid, 'Not an id: use one exactly as a tool result gave it.')
}
