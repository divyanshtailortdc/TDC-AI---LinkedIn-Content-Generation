import { createHash } from 'node:crypto'

function canonicalizeValue(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (Array.isArray(value)) {
    return value.map(item =>
      item === undefined ? null : canonicalizeValue(item)
    )
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      const entry = record[key]
      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry)
      }
    }
    return sorted
  }
  return value
}

/**
 * Produces deterministic JSON with sorted object keys so argument hashes match
 * across JSON serialization and database round-trips.
 */
export function canonicalJson(value: unknown): string {
  const normalized = canonicalizeValue(value)
  return JSON.stringify(normalized) ?? 'null'
}

/**
 * Computes a SHA-256 hex digest over a tool call's canonicalized arguments.
 */
export function hashToolArgs(input: unknown): string {
  return createHash('sha256').update(canonicalJson(input ?? {})).digest('hex')
}
