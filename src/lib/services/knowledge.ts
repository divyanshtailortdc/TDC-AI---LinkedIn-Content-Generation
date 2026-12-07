import 'server-only'

import { createHash } from 'node:crypto'
import { db } from '@/db'
import { knowledgeDocumentsTable } from '@/db/schema'
import { requireOwnedAccount } from '@/lib/account-guard'
import { indexKnowledgeDocument } from '@/lib/ai/embeddings'
import { extractKnowledgeClaims } from '@/lib/ai/skills/knowledge-extraction'
import { withAiSpend } from '@/lib/ai/spend'
import { idSchema } from '@/lib/ids'
import { scopeForActor } from '@/lib/knowledge/scope'
import { createSingleDocumentSource, deleteDocument } from '@/lib/knowledge/sources'
import {
  AccountIdSchema,
  KnowledgeDocumentSchema,
  parseSetupPayload,
  SetupInputError
} from '@/lib/setup-payloads'
import { and, desc, eq, ne } from 'drizzle-orm'
import type { ActorContext } from './context'

export type KnowledgeDocumentInput = {
  accountId: string
  title: string
  sourceType: 'url' | 'artifact'
  sourceUrl?: string
  content: string
}

const DocumentIdSchema = idSchema('Invalid document identifier')

export function hashKnowledgeContent(title: string, content: string): string {
  return createHash('sha256')
    .update(`${title.trim()}\n${content.trim()}`)
    .digest('hex')
}

export async function listKnowledgeDocumentsForIdentity(
  accountId: string,
  limit = 25
) {
  const rows = await db
    .select({
      id: knowledgeDocumentsTable.id,
      title: knowledgeDocumentsTable.title,
      sourceType: knowledgeDocumentsTable.sourceType,
      sourceUrl: knowledgeDocumentsTable.sourceUrl,
      wordCount: knowledgeDocumentsTable.wordCount,
      summary: knowledgeDocumentsTable.summary,
      topics: knowledgeDocumentsTable.topics,
      keyClaims: knowledgeDocumentsTable.keyClaims,
      publishedAt: knowledgeDocumentsTable.publishedAt,
      createdAt: knowledgeDocumentsTable.createdAt
    })
    .from(knowledgeDocumentsTable)
    .where(
      and(
        eq(knowledgeDocumentsTable.accountId, accountId),
        // Pages crawled from a website are listed with their website.
        ne(knowledgeDocumentsTable.sourceType, 'site')
      )
    )
    .orderBy(desc(knowledgeDocumentsTable.createdAt))
    .limit(limit)

  return rows.map(r => ({
    id: r.id,
    title: r.title,
    sourceType: r.sourceType,
    sourceUrl: r.sourceUrl,
    wordCount: r.wordCount,
    summary: r.summary,
    topics: r.topics ?? [],
    claimsCount: r.keyClaims?.length ?? 0,
    publishedAt: r.publishedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString()
  }))
}

export async function saveKnowledgeDocumentForActor(
  userId: string,
  rawPayload: KnowledgeDocumentInput
) {
  const payload = parseSetupPayload(KnowledgeDocumentSchema, rawPayload)
  await requireOwnedAccount(userId, payload.accountId)
  if (!payload.title.trim() || !payload.content.trim()) {
    throw new SetupInputError('Title and content are required')
  }

  const spend = {
    source: 'identity',
    accountId: payload.accountId,
    userId
  } as const

  const extraction = await withAiSpend(spend, () =>
    extractKnowledgeClaims(payload.title, payload.content)
  )
  const content = payload.content.trim()
  const title = payload.title.trim()
  const contentHash = hashKnowledgeContent(title, content)

  const sourceUrl = payload.sourceUrl || null
  const now = new Date()
  // Each document added one at a time has a source of its own: a page
  // (read again only when someone presses Refresh) or pasted text.
  const inserted = await db.transaction(async tx => {
    const source = await createSingleDocumentSource(tx, {
      accountId: payload.accountId,
      kind: payload.sourceType === 'url' && sourceUrl ? 'page' : 'text',
      url: sourceUrl,
      label: title
    })
    const [row] = await tx
      .insert(knowledgeDocumentsTable)
      .values({
        accountId: payload.accountId,
        sourceId: source.id,
        title,
        sourceType: payload.sourceType,
        sourceUrl,
        canonicalUrl: source.kind === 'page' ? source.url : null,
        content,
        contentHash,
        summary: extraction.summary,
        topics: extraction.topics,
        keyClaims: extraction.claims,
        wordCount: content.split(/\s+/).filter(Boolean).length,
        fetchedAt: source.kind === 'page' ? now : null,
        changedAt: now
      })
      .returning()
    return row
  })

  if (inserted) {
    try {
      await withAiSpend(spend, () => indexKnowledgeDocument(inserted))
    } catch (err) {
      console.warn(`Could not embed knowledge document ${inserted.id}:`, err)
    }
  }

  return { docId: inserted?.id }
}

export async function deleteKnowledgeDocumentForActor(
  actor: ActorContext,
  rawDocId: string
) {
  const docId = parseSetupPayload(DocumentIdSchema, rawDocId)
  const accountId = parseSetupPayload(AccountIdSchema, actor.accountId)
  const scope = await scopeForActor({ userId: actor.userId, accountId })
  // The document's source goes with it; a website's page is excluded instead.
  const outcome = await deleteDocument(scope, docId)
  return { outcome }
}
