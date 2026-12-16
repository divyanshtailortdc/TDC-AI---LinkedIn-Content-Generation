import {
  learningSignalsTable,
  writingPreferencesTable,
  writingProfilesTable
} from '@/db/schema'
import type { IdentityDb, IdentityTx } from '@/lib/identity-write'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'

/**
 * Forgets what was learned for an identity: the preferences learned from its
 * edits and verdicts go, the signals not yet read are set aside, and learning
 * starts again from `now` (only what happens after is read). Rules the author
 * wrote or edited themselves stay: they are theirs, not learned. Used by
 * Reset on the learning page and when an identity switches to another
 * company, whose posts taught a different brand's preferences. No
 * `server-only`, so the identity switch can run it in its transaction.
 */
export async function forgetLearned(
  tx: IdentityDb | IdentityTx,
  accountId: string,
  now = new Date()
): Promise<void> {
  await tx
    .delete(writingPreferencesTable)
    .where(
      and(
        eq(writingPreferencesTable.accountId, accountId),
        inArray(writingPreferencesTable.origin, ['learned', 'pattern']),
        eq(writingPreferencesTable.userEdited, false)
      )
    )
  await tx
    .update(learningSignalsTable)
    .set({ distilledAt: now })
    .where(
      and(eq(learningSignalsTable.accountId, accountId), isNull(learningSignalsTable.distilledAt))
    )
  await tx
    .insert(writingProfilesTable)
    .values({ accountId, resetAt: now, harvestedAt: now, version: 1 })
    .onConflictDoUpdate({
      target: writingProfilesTable.accountId,
      set: {
        resetAt: now,
        harvestedAt: now,
        lastError: null,
        version: sql`${writingProfilesTable.version} + 1`,
        updatedAt: now
      }
    })
}
