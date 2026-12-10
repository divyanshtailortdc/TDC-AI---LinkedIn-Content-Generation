import assert from 'node:assert'
import { randomUUID } from 'node:crypto'
import { after, before, describe, it } from 'node:test'

/**
 * The daily email limit (src/lib/email/daily-limit.ts) against a real
 * database: many sends at once never take more slots than the limit.
 *
 * Needs DATABASE_URL in the shell (not .env), on this machine, e.g. the
 * local Docker database:
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/tdc_linkedin_engine
 * Uses its own identifier, so the real day's count is untouched, and removes
 * its rows.
 */

const url = process.env.DATABASE_URL
const local = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url)
const identifier = `email-daily-send:test-${randomUUID()}`

type DailyLimit = typeof import('../src/lib/email/daily-limit')
type Database = typeof import('../src/db')

describe('daily email limit', { skip: !local }, () => {
  let limit: DailyLimit
  let database: Database

  before(async () => {
    limit = await import('../src/lib/email/daily-limit')
    database = await import('../src/db')
  })

  after(async () => {
    const { authVerificationsTable } = database.schema
    const { eq } = await import('drizzle-orm')
    await database.db
      .delete(authVerificationsTable)
      .where(eq(authVerificationsTable.identifier, identifier))
    await database.db.$client.end()
  })

  it('gives out exactly the limit to concurrent senders', async () => {
    const slots = await Promise.all(
      Array.from({ length: 30 }, () => limit.takeDailySendSlot(7, identifier))
    )
    const taken = slots.filter((slot): slot is string => slot !== null)
    assert.strictEqual(taken.length, 7)
    assert.strictEqual(new Set(taken).size, 7)
    assert.strictEqual(await limit.takeDailySendSlot(7, identifier), null)

    // A failed email gives its slot back: exactly one more fits.
    await limit.releaseDailySendSlot(taken[0]!)
    const again = await Promise.all(
      Array.from({ length: 5 }, () => limit.takeDailySendSlot(7, identifier))
    )
    assert.strictEqual(again.filter(Boolean).length, 1)
  })

  it('no longer counts slots older than a day', async () => {
    const { authVerificationsTable } = database.schema
    const { eq, sql } = await import('drizzle-orm')
    await database.db
      .update(authVerificationsTable)
      .set({ expiresAt: sql`now() - interval '1 second'` })
      .where(eq(authVerificationsTable.identifier, identifier))
    assert.ok(await limit.takeDailySendSlot(7, identifier))
    const left = await database.db
      .select()
      .from(authVerificationsTable)
      .where(eq(authVerificationsTable.identifier, identifier))
    assert.strictEqual(left.length, 1, 'expired slots were removed')
  })
})
