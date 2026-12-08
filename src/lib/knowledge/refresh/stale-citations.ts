import 'server-only'

import { db } from '@/db'
import { blogsTable, postCitationsTable, postDraftsTable } from '@/db/schema'
import { articleUrlKey } from '@/lib/intel/links'
import type { LintFinding } from '@/lib/lint/run-linter'
import { and, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm'

/**
 * Content made from an old version of a page (docs/KNOWLEDGE_BASE_RAG.md
 * §5.4): when a crawled page changes or goes, unpublished posts and draft
 * blogs that quote it are checked. A quote no longer on the page adds a
 * "source changed" finding to the post's or blog's checks, for the writer to
 * look at. Published posts and blogs are never touched.
 */

export const STALE_SOURCE_RULE = 'source_changed'

const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()
const short = (s: string) =>
  s.length > 90 ? `${s.slice(0, 87).trimEnd()}…` : s

/** The finding for a quote, or null when the page still says it. */
export function staleQuoteFinding(
  quote: string | null | undefined,
  url: string,
  pageText: string | null
): LintFinding | null {
  const q = squash(quote ?? '')
  if (q.length < 15) return null
  if (pageText !== null && squash(pageText).includes(q)) return null
  return {
    rule: STALE_SOURCE_RULE,
    severity: 'warning',
    message:
      pageText === null
        ? `A source was removed from its site: ${url} no longer exists, so “${short(quote!.trim())}” can no longer be checked there.`
        : `A source changed: ${url} no longer says “${short(quote!.trim())}”. Check the figure before publishing.`,
    passed: false
  }
}

const withFinding = (
  findings: LintFinding[] | null | undefined,
  finding: LintFinding
) =>
  (findings ?? []).some(
    f => f.rule === finding.rule && f.message === finding.message
  )
    ? null
    : [...(findings ?? []), finding]

/** Flags the identity's unpublished content quoting `url` whose quote is no longer there (`pageText` null: the page is gone). */
export async function flagStaleCitations(
  accountId: string,
  url: string,
  pageText: string | null
): Promise<number> {
  const key = articleUrlKey(url)
  let flagged = 0
  try {
    const citations = await db
      .select({
        draftId: postCitationsTable.draftId,
        quote: postCitationsTable.quote,
        sourceUrl: postCitationsTable.sourceUrl
      })
      .from(postCitationsTable)
      .innerJoin(
        postDraftsTable,
        eq(postDraftsTable.id, postCitationsTable.draftId)
      )
      .where(
        and(
          eq(postDraftsTable.accountId, accountId),
          isNull(postDraftsTable.postedAt),
          ne(postDraftsTable.status, 'rejected'),
          isNotNull(postCitationsTable.sourceUrl)
        )
      )
      .limit(2000)
    const byDraft = new Map<string, LintFinding[]>()
    for (const c of citations) {
      if (!c.sourceUrl || articleUrlKey(c.sourceUrl) !== key) continue
      const finding = staleQuoteFinding(c.quote, url, pageText)
      if (finding)
        byDraft.set(c.draftId, [...(byDraft.get(c.draftId) ?? []), finding])
    }
    if (byDraft.size > 0) {
      const drafts = await db
        .select({
          id: postDraftsTable.id,
          lintFindings: postDraftsTable.lintFindings
        })
        .from(postDraftsTable)
        .where(
          and(
            eq(postDraftsTable.accountId, accountId),
            inArray(postDraftsTable.id, [...byDraft.keys()])
          )
        )
      for (const draft of drafts) {
        let findings = draft.lintFindings ?? []
        for (const finding of byDraft.get(draft.id) ?? [])
          findings = withFinding(findings, finding) ?? findings
        if (findings.length === (draft.lintFindings ?? []).length) continue
        await db
          .update(postDraftsTable)
          .set({ lintFindings: findings })
          .where(eq(postDraftsTable.id, draft.id))
        flagged++
      }
    }

    const blogs = await db
      .select({
        id: blogsTable.id,
        sources: blogsTable.sources,
        checks: blogsTable.checks
      })
      .from(blogsTable)
      .where(
        and(eq(blogsTable.accountId, accountId), eq(blogsTable.status, 'draft'))
      )
      .limit(500)
    for (const blog of blogs) {
      let checks = blog.checks ?? []
      for (const source of blog.sources ?? []) {
        if (!source.url || articleUrlKey(source.url) !== key) continue
        for (const quote of source.quotes?.length
          ? source.quotes
          : [source.quote]) {
          const finding = staleQuoteFinding(quote, url, pageText)
          if (finding) checks = withFinding(checks, finding) ?? checks
        }
      }
      if (checks.length === (blog.checks ?? []).length) continue
      await db
        .update(blogsTable)
        .set({ checks })
        .where(eq(blogsTable.id, blog.id))
      flagged++
    }
  } catch (err) {
    // A missed flag must not fail the page's refresh.
    console.warn(`Could not check content quoting ${url}:`, err)
  }
  return flagged
}
