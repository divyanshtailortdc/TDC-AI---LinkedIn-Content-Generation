import 'server-only'

import { db } from '@/db'
import { documentChunksTable, knowledgeDocumentsTable } from '@/db/schema'
import { NotFoundError } from '@/lib/account-guard'
import { and, asc, eq } from 'drizzle-orm'
import { HEADING_SEPARATOR } from './index/chunk'
import type { KnowledgeScope } from './scope'
import type { PageType } from './types'

/** The most text one read returns (Robin's inline limit); longer pages are read by section. */
export const MAX_SECTION_CHARS = 5000

/** What a section without a heading is called (the text before the first heading). */
export const UNTITLED_SECTION = 'Introduction'

export interface DocumentOutline {
  id: string
  title: string
  url: string | null
  pageType: PageType | null
  changedAt: string | null
  summary: string | null
  /** In page order, with how much text each holds. */
  sections: Array<{ heading: string; chars: number }>
}

export interface DocumentRead {
  outline: DocumentOutline
  /** The section asked for, or the whole page when it is short and none was asked for. */
  text: { heading: string | null; content: string; truncated: boolean } | null
  /** A section that does not exist; the outline says which do. */
  error?: string
}

const cut = (text: string) =>
  text.length > MAX_SECTION_CHARS
    ? { content: text.slice(0, MAX_SECTION_CHARS), truncated: true }
    : { content: text, truncated: false }

/**
 * One document of the identity, for the agent's getKnowledgeDocument: its
 * outline from its chunks' heading paths, and one section's text (a heading
 * and everything under it). Only readable (active) documents; another
 * identity's id is "not found".
 */
export async function readKnowledgeDocument(
  scope: KnowledgeScope,
  documentId: string,
  section?: string | null
): Promise<DocumentRead> {
  const [doc] = await db
    .select({
      id: knowledgeDocumentsTable.id,
      title: knowledgeDocumentsTable.title,
      url: knowledgeDocumentsTable.canonicalUrl,
      sourceUrl: knowledgeDocumentsTable.sourceUrl,
      pageType: knowledgeDocumentsTable.pageType,
      changedAt: knowledgeDocumentsTable.changedAt,
      summary: knowledgeDocumentsTable.summary,
      status: knowledgeDocumentsTable.status
    })
    .from(knowledgeDocumentsTable)
    .where(
      and(
        eq(knowledgeDocumentsTable.id, documentId),
        eq(knowledgeDocumentsTable.accountId, scope.accountId)
      )
    )
    .limit(1)
  if (!doc || doc.status !== 'active')
    throw new NotFoundError('Knowledge document')

  const chunks = (
    await db
      .select({
        kind: documentChunksTable.kind,
        headingPath: documentChunksTable.headingPath,
        content: documentChunksTable.content
      })
      .from(documentChunksTable)
      .where(
        and(
          eq(documentChunksTable.documentId, doc.id),
          eq(documentChunksTable.accountId, scope.accountId)
        )
      )
      .orderBy(asc(documentChunksTable.chunkIndex))
  ).filter(c => c.kind !== 'summary')

  const headingOf = (c: { headingPath: string | null }) =>
    c.headingPath?.trim() || UNTITLED_SECTION
  const sections: DocumentOutline['sections'] = []
  for (const chunk of chunks) {
    const heading = headingOf(chunk)
    const last = sections[sections.length - 1]
    if (last?.heading === heading) last.chars += chunk.content.length
    else sections.push({ heading, chars: chunk.content.length })
  }
  const outline: DocumentOutline = {
    id: doc.id,
    title: doc.title,
    url: doc.url ?? doc.sourceUrl,
    pageType: doc.pageType,
    changedAt: doc.changedAt?.toISOString() ?? null,
    summary: doc.summary,
    sections
  }

  const wanted = section?.trim()
  if (!wanted) {
    const whole = chunks.map(c => c.content).join('\n\n')
    return {
      outline,
      text:
        whole.length <= MAX_SECTION_CHARS
          ? { heading: null, ...cut(whole) }
          : null
    }
  }
  // "Pricing › Pro" is found as itself, as "Pricing" (with everything under
  // it) or by its last heading, "Pro".
  const w = wanted.toLowerCase()
  const under = (heading: string) => {
    const h = heading.toLowerCase()
    return (
      h === w ||
      h.startsWith(`${w}${HEADING_SEPARATOR}`) ||
      h.endsWith(`${HEADING_SEPARATOR}${w}`)
    )
  }
  const picked = chunks.filter(c => under(headingOf(c)))
  if (picked.length === 0) {
    return {
      outline,
      text: null,
      error: `There is no section "${wanted}". Pick one from the outline.`
    }
  }
  return {
    outline,
    text: { heading: wanted, ...cut(picked.map(c => c.content).join('\n\n')) }
  }
}
