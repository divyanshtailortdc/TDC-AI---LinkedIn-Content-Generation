import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'
import type { KnowledgeDocument } from '../../src/db/schema'
import * as schema from '../../src/db/schema'
import { defaultSourceSettings } from '../../src/lib/knowledge/types'

/** The knowledge-document columns added for sources and crawling, as an active pasted text has them. */
export const KNOWLEDGE_DOCUMENT_DEFAULTS = {
  sourceId: '00000000-0000-4000-8000-000000000000',
  canonicalUrl: null,
  status: 'active',
  pageType: null,
  language: null,
  structured: null,
  modifiedAt: null,
  etag: null,
  lastModified: null,
  sitemapLastmod: null,
  fetchedAt: null,
  changedAt: null,
  lastSeenAt: null,
  goneAt: null,
  redirectedTo: null,
  priority: 0,
  depth: 0,
  unchangedStreak: 0,
  refreshDueAt: null,
  attempts: 0,
  lockedAt: null,
  lastError: null
} satisfies Partial<KnowledgeDocument>

type TestDb = PgDatabase<PostgresJsQueryResultHKT, any, any>

/** A source for a document a test inserts by hand: a page when it has an address, else text. */
export async function insertKnowledgeSource(
  database: TestDb,
  accountId: string,
  options: { url?: string | null; label?: string } = {}
): Promise<string> {
  const kind = options.url ? 'page' : 'text'
  const [row] = await database
    .insert(schema.knowledgeSourcesTable)
    .values({
      accountId,
      kind,
      url: options.url ?? null,
      label: options.label ?? 'Test document',
      settings: defaultSourceSettings(kind)
    })
    .returning({ id: schema.knowledgeSourcesTable.id })
  return row!.id
}
