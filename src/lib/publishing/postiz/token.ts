import {
  platformConnectionsTable,
  postizConnectionsTable,
  type PostizConnection
} from '@/db/schema'
import { and, eq } from 'drizzle-orm'
import type { PublishingDb } from '../connection'
import { ConnectionError } from '../errors'
import { decryptToken, encryptToken, TokenDecryptionError } from '../token-crypto'

/**
 * A user's Postiz organization key: stored encrypted with the app's key,
 * bound to the user's id, so a key copied onto another user's row fails to
 * decrypt instead of reaching the wrong organization. Always looked up by
 * the owner's id as well as the row's. No `server-only` import, so tests can
 * run it.
 */

export const encryptPostizKey = (key: Buffer, userId: string, apiKey: string) =>
  encryptToken(apiKey, key, userId)

/** The user's Postiz connection, or null when they never connected Postiz. */
export async function getPostizConnection(
  database: PublishingDb,
  userId: string
): Promise<PostizConnection | null> {
  const [row] = await database
    .select()
    .from(postizConnectionsTable)
    .where(eq(postizConnectionsTable.userId, userId))
    .limit(1)
  return row ?? null
}

const RECONNECT = 'Your Postiz connection needs reconnecting. Reconnect Postiz in Settings.'

/**
 * The decrypted key of the owner's own Postiz connection, and the stored
 * (encrypted) value it came from, for markPostizExpired. Throws a
 * ConnectionError unless it is connected and readable.
 */
export async function usablePostizKey(
  database: PublishingDb,
  key: Buffer,
  owner: { connectionId: string; userId: string },
  now = new Date()
): Promise<{ apiKey: string; stored: string }> {
  const [row] = await database
    .select()
    .from(postizConnectionsTable)
    .where(
      and(
        eq(postizConnectionsTable.id, owner.connectionId),
        // The owner's own, never another user's.
        eq(postizConnectionsTable.userId, owner.userId)
      )
    )
    .limit(1)
  if (!row || row.status === 'disconnected' || !row.apiKey) {
    throw new ConnectionError('Connect Postiz in Settings to publish.', 'not_connected')
  }
  if (row.status === 'expired') {
    throw new ConnectionError(row.lastError ?? RECONNECT, 'reauth_required')
  }
  try {
    return { apiKey: decryptToken(row.apiKey, key, owner.userId), stored: row.apiKey }
  } catch (err) {
    if (err instanceof TokenDecryptionError) {
      await markPostizExpired(database, row.id, row.apiKey, RECONNECT, now)
      throw new ConnectionError(RECONNECT, 'reauth_required')
    }
    throw err
  }
}

/**
 * Marks the Postiz connection expired, and every network connection through
 * it, only while it still holds the key that failed (`stored`; null: any):
 * a reconnect in the meantime is left alone.
 */
export async function markPostizExpired(
  database: PublishingDb,
  connectionId: string,
  stored: string | null,
  message: string,
  now = new Date()
): Promise<boolean> {
  return database.transaction(async tx => {
    const [row] = await tx
      .update(postizConnectionsTable)
      .set({ status: 'expired', lastError: message, updatedAt: now })
      .where(
        and(
          eq(postizConnectionsTable.id, connectionId),
          eq(postizConnectionsTable.status, 'connected'),
          stored ? eq(postizConnectionsTable.apiKey, stored) : undefined
        )
      )
      .returning({ id: postizConnectionsTable.id })
    if (!row) return false
    await tx
      .update(platformConnectionsTable)
      .set({ status: 'expired', lastError: message, updatedAt: now })
      .where(
        and(
          eq(platformConnectionsTable.postizConnectionId, connectionId),
          eq(platformConnectionsTable.status, 'connected')
        )
      )
    return true
  })
}
