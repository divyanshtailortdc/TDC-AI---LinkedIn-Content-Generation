import { bundleTeamsTable, type PlatformConnection } from '@/db/schema'
import { getPlatform } from '@/lib/platforms'
import { and, eq } from 'drizzle-orm'
import type { PublishingDb } from '../connection'
import { ConnectionError } from '../errors'

/**
 * What a connection through Bundle.social publishes with: its identity's
 * Bundle team id. There is no per-customer secret (the API key is the app's,
 * in the config); what keeps customers apart is that a connection only ever
 * resolves to the team of its own identity, owned by its own user. No
 * `server-only` import, so tests can run it.
 */
export async function usableBundleTeamId(
  database: PublishingDb,
  connection: Pick<PlatformConnection, 'bundleTeamRef' | 'userId' | 'accountId' | 'platform'>
): Promise<string> {
  const name = getPlatform(connection.platform).name
  if (!connection.bundleTeamRef || !connection.accountId) {
    throw new ConnectionError(
      `Connect ${name} in Settings → Integrations to publish.`,
      'not_connected'
    )
  }
  const [team] = await database
    .select({ bundleTeamId: bundleTeamsTable.bundleTeamId })
    .from(bundleTeamsTable)
    .where(
      and(
        eq(bundleTeamsTable.id, connection.bundleTeamRef),
        // The connection's own owner and identity, never another's.
        eq(bundleTeamsTable.userId, connection.userId),
        eq(bundleTeamsTable.accountId, connection.accountId)
      )
    )
    .limit(1)
  if (!team?.bundleTeamId) {
    throw new ConnectionError(
      `Connect ${name} in Settings → Integrations to publish.`,
      'not_connected'
    )
  }
  return team.bundleTeamId
}
