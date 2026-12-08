import 'server-only'

import { db } from '@/db'
import { knowledgeCrawlsTable, knowledgeDocumentsTable } from '@/db/schema'
import { and, eq, lt, sql } from 'drizzle-orm'
import { deleteOrphanSources } from './sources'
import { KNOWLEDGE_LIMITS } from './types'

/**
 * Daily upkeep of the knowledge base: removed pages kept as tombstones for
 * 30 days (so the page list can say "removed from the site on 3 Dec" and old
 * citations still resolve) are deleted after that; crawl history older than
 * 90 days goes, except each source's latest crawl; and sources left with no
 * document (other than websites) are deleted.
 */
export async function tidyKnowledge(now = new Date()) {
  const tombstones = await db
    .delete(knowledgeDocumentsTable)
    .where(
      and(
        eq(knowledgeDocumentsTable.status, 'gone'),
        lt(
          knowledgeDocumentsTable.goneAt,
          new Date(now.getTime() - KNOWLEDGE_LIMITS.tombstoneDays * 86_400_000)
        )
      )
    )
    .returning({ id: knowledgeDocumentsTable.id })
  const crawls = await db
    .delete(knowledgeCrawlsTable)
    .where(
      and(
        lt(
          knowledgeCrawlsTable.startedAt,
          new Date(
            now.getTime() - KNOWLEDGE_LIMITS.crawlHistoryDays * 86_400_000
          )
        ),
        sql`${knowledgeCrawlsTable.status} <> 'fetching'`,
        sql`${knowledgeCrawlsTable.id} <> (select k.id from knowledge_crawls k where k.source_id = ${knowledgeCrawlsTable.sourceId} order by k.started_at desc limit 1)`
      )
    )
    .returning({ id: knowledgeCrawlsTable.id })
  const sources = await deleteOrphanSources()
  return { tombstones: tombstones.length, crawls: crawls.length, sources }
}
