import {
  accountsTable,
  blogsTable,
  feedbackTable,
  ideasTable,
  postDraftsTable
} from '@/db/schema'
import { inlineText, type BlogInline } from '@/lib/blogs/doc'
import { DEFAULT_FORMAT } from '@/lib/formats'
import type { IdentityDb } from '@/lib/identity-write'
import { and, desc, eq, isNotNull, ne, sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { ReviewHistory } from './context-blocks'

/**
 * Made since the identity was last switched to another company
 * (accounts.context_since; src/lib/identity-switch.ts): the posts, ideas and
 * rejections from before belong to the old company, and would steer the new
 * one's ideas towards its subjects. Everything counts when it was never
 * switched.
 */
function sinceSwitch(column: AnyPgColumn, accountId: string): SQL {
  return sql`${column} >= coalesce((select ${accountsTable.contextSince} from ${accountsTable} where ${accountsTable.id} = ${accountId}), '-infinity'::timestamptz)`
}

/**
 * Enough to spot a repeat or a pattern in rejections without bloating prompts.
 * `otherDrafts` covers every non-LinkedIn format together; each format reads
 * its own from it (forFormat).
 */
const HISTORY_LIMITS = { drafts: 30, otherDrafts: 90, ideas: 40, rejectionReasons: 8, blogs: 8 }

/** What the reviewer has seen and decided, for prompts; see sinceSwitch. */
export async function loadReviewHistory(
  database: IdentityDb,
  accountId: string
): Promise<ReviewHistory> {
  const draftColumns = {
    id: postDraftsTable.id,
    hook: postDraftsTable.hook,
    originalHook: postDraftsTable.originalHook,
    body: postDraftsTable.body,
    cta: postDraftsTable.cta,
    status: postDraftsTable.status,
    ideaId: postDraftsTable.ideaId
  }
  const [drafts, otherDrafts, ideas, feedback, blogs] = await Promise.all([
    // LinkedIn posts only, exactly as before other formats existed.
    database
      .select(draftColumns)
      .from(postDraftsTable)
      .where(
        and(
          eq(postDraftsTable.accountId, accountId),
          eq(postDraftsTable.formatId, DEFAULT_FORMAT),
          sinceSwitch(postDraftsTable.createdAt, accountId)
        )
      )
      .orderBy(desc(postDraftsTable.createdAt))
      .limit(HISTORY_LIMITS.drafts),
    database
      .select({ ...draftColumns, formatId: postDraftsTable.formatId })
      .from(postDraftsTable)
      .where(
        and(
          eq(postDraftsTable.accountId, accountId),
          ne(postDraftsTable.formatId, DEFAULT_FORMAT),
          sinceSwitch(postDraftsTable.createdAt, accountId)
        )
      )
      .orderBy(desc(postDraftsTable.createdAt))
      .limit(HISTORY_LIMITS.otherDrafts),
    database
      .select({
        title: ideasTable.title,
        hook: ideasTable.hook,
        hookConcept: ideasTable.hookConcept,
        thesis: ideasTable.thesis,
        coreArgument: ideasTable.coreArgument,
        status: ideasTable.status,
        runId: ideasTable.runId,
        perspectiveAngle: ideasTable.perspectiveAngle
      })
      .from(ideasTable)
      .where(
        and(
          eq(ideasTable.accountId, accountId),
          sinceSwitch(ideasTable.createdAt, accountId)
        )
      )
      .orderBy(desc(ideasTable.createdAt))
      .limit(HISTORY_LIMITS.ideas),
    database
      .select({ reasonText: feedbackTable.reasonText })
      .from(feedbackTable)
      .where(
        and(
          eq(feedbackTable.accountId, accountId),
          eq(feedbackTable.verdict, 'rejected'),
          isNotNull(feedbackTable.reasonText),
          sinceSwitch(feedbackTable.createdAt, accountId)
        )
      )
      .orderBy(desc(feedbackTable.createdAt))
      .limit(HISTORY_LIMITS.rejectionReasons),
    database
      .select({
        id: blogsTable.id,
        title: blogsTable.title,
        keyword: blogsTable.primaryKeyword,
        // Its first paragraph only, not the whole document.
        firstParagraph: sql<{ content?: BlogInline[] } | null>`jsonb_path_query_first(${blogsTable.content}, '$.content[*] ? (@.type == "paragraph")')`
      })
      .from(blogsTable)
      .where(
        and(
          eq(blogsTable.accountId, accountId),
          eq(blogsTable.generationStatus, 'ready'),
          sinceSwitch(blogsTable.createdAt, accountId)
        )
      )
      .orderBy(desc(blogsTable.createdAt))
      .limit(HISTORY_LIMITS.blogs)
  ])

  return {
    drafts,
    otherDrafts,
    ideas: ideas.map(i => ({
      title: i.title || i.hook,
      hookConcept: i.hookConcept || i.hook,
      thesis: i.thesis || '',
      coreArgument: i.coreArgument || '',
      status: i.status,
      runId: i.runId,
      perspectiveAngle: i.perspectiveAngle
    })),
    rejectionReasons: feedback
      .map(f => f.reasonText?.trim() || '')
      .filter(Boolean),
    blogs: blogs
      .filter(b => b.title.trim())
      .map(b => ({
        id: b.id,
        title: b.title,
        keyword: b.keyword,
        // Its first paragraph, as far as a reader reads before deciding.
        opening: inlineText(b.firstParagraph?.content).trim().slice(0, 280)
      }))
  }
}

/**
 * Everything the identity has made, by what it says, for ideation's repeat
 * check by meaning (../semantic-repeats): ideas well beyond the 40 prompts
 * read, posts that came from no idea (made from media or a shared post) and
 * blogs. An idea that rewords any of them is a repeat.
 */
export async function loadMeaningHistory(
  database: IdentityDb,
  accountId: string,
  excludeRunId?: string | null
): Promise<Array<{ title: string; thesis: string }>> {
  const [ideas, posts, blogs] = await Promise.all([
    database
      .select({ title: ideasTable.title, hook: ideasTable.hook, thesis: ideasTable.thesis, runId: ideasTable.runId })
      .from(ideasTable)
      .where(and(eq(ideasTable.accountId, accountId), sinceSwitch(ideasTable.createdAt, accountId)))
      .orderBy(desc(ideasTable.createdAt))
      .limit(150),
    database
      .select({ hook: postDraftsTable.hook, body: postDraftsTable.body })
      .from(postDraftsTable)
      .where(
        and(
          eq(postDraftsTable.accountId, accountId),
          sql`${postDraftsTable.ideaId} is null`,
          ne(postDraftsTable.status, 'rejected'),
          sinceSwitch(postDraftsTable.createdAt, accountId)
        )
      )
      .orderBy(desc(postDraftsTable.createdAt))
      .limit(40),
    database
      .select({ title: blogsTable.title, description: blogsTable.metaDescription })
      .from(blogsTable)
      .where(and(eq(blogsTable.accountId, accountId), sinceSwitch(blogsTable.createdAt, accountId)))
      .orderBy(desc(blogsTable.createdAt))
      .limit(30)
  ])
  const firstSentence = (text: string) => text.split(/(?<=[.!?])\s+|\n+/)[0]?.trim() ?? ''
  return [
    ...ideas
      .filter(i => !excludeRunId || i.runId !== excludeRunId)
      .map(i => ({ title: i.title || i.hook, thesis: i.thesis || '' })),
    ...posts.map(p => ({ title: p.hook.trim(), thesis: firstSentence(p.body) })),
    ...blogs.filter(b => b.title.trim()).map(b => ({ title: b.title, thesis: b.description }))
  ].filter(item => item.title.trim())
}
