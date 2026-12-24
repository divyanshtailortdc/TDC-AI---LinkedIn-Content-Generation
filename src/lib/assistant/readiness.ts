import 'server-only'

import { db } from '@/db'
import {
  ideasTable,
  knowledgeDocumentsTable,
  postDraftsTable,
  runsTable
} from '@/db/schema'
import { isAICapable } from '@/lib/ai'
import { existingPostFormats } from '@/lib/ai/pipeline/idea-posts'
import { AiSpendLimitError, assertWithinAiSpendLimit, withAiSpend } from '@/lib/ai/spend'
import { FORMATS, type FormatId } from '@/lib/formats'
import { formatsStillToDraft } from '@/lib/formats/drafted'
import { isUuid } from '@/lib/ids'
import { getPlatform } from '@/lib/platforms'
import { isPublishingConfigured } from '@/lib/publishing/config'
import { hasLivePublication } from '@/lib/publishing/publication-queries'
import { isWebSearchConfigured } from '@/lib/research/web-search'
import { ACTIVE_RUN_STATUSES } from '@/lib/run-status'
import type { ActorContext } from '@/lib/services/context'
import { draftableFormats } from '@/lib/services/ideas'
import { and, count, desc, eq, inArray } from 'drizzle-orm'

/**
 * What stands in the way of the work Kavi is about to start, checked before
 * it starts: an idea run, reading a file for ideas, writing posts, a
 * rewrite. The cards show it before and when the user clicks, and the tools
 * (./content-tools.ts) check it again before they start anything, so a
 * refusal comes at once and in plain words, not minutes later from the
 * background. The services keep their own checks.
 */

export type GenerationWork = 'run' | 'file' | 'write' | 'rewrite'

export interface GenerationProblem {
  message: string
  /** Where the user can put it right. */
  link?: { href: string; label: string }
  /** The work cannot start; otherwise the user may go on anyway. */
  blocks: boolean
}

const blocks = (
  message: string,
  link?: GenerationProblem['link']
): GenerationProblem => ({ message, blocks: true, ...(link && { link }) })

const warns = (
  message: string,
  link?: GenerationProblem['link']
): GenerationProblem => ({ message, blocks: false, ...(link && { link }) })

/** The identity's run that is queued or under way, if any. */
export async function activeRunId(accountId: string): Promise<string | null> {
  const [run] = await db
    .select({ id: runsTable.id })
    .from(runsTable)
    .where(
      and(
        eq(runsTable.accountId, accountId),
        inArray(runsTable.status, ACTIVE_RUN_STATUSES)
      )
    )
    .orderBy(desc(runsTable.createdAt))
    .limit(1)
  return run?.id ?? null
}

/** AI set up on this server, and money left to spend on this work. */
async function aiProblems(
  actor: ActorContext,
  work: GenerationWork
): Promise<GenerationProblem[]> {
  if (!isAICapable) return [blocks('AI is not set up on this server.')]
  try {
    await withAiSpend(
      {
        // As the work itself is charged.
        source: work === 'run' || work === 'write' ? 'runs' : 'posts',
        userId: actor.userId,
        accountId: actor.accountId
      },
      () => assertWithinAiSpendLimit()
    )
    return []
  } catch (err) {
    if (err instanceof AiSpendLimitError) return [blocks(err.message)]
    throw err
  }
}

/** A run with neither pages to read nor the web to search has no facts to use. */
async function nothingToResearch(accountId: string): Promise<boolean> {
  if (isWebSearchConfigured) return false
  const [knowledge] = await db
    .select({ n: count() })
    .from(knowledgeDocumentsTable)
    .where(eq(knowledgeDocumentsTable.accountId, accountId))
  return (knowledge?.n ?? 0) === 0
}

/** What stands in the way of an idea run, or of reading a file for ideas. */
export async function ideaProblems(
  actor: ActorContext,
  work: 'run' | 'file'
): Promise<GenerationProblem[]> {
  const [ai, running, noFacts] = await Promise.all([
    aiProblems(actor, work),
    work === 'run' ? activeRunId(actor.accountId) : null,
    work === 'run' ? nothingToResearch(actor.accountId) : false
  ])
  return [
    ...ai,
    ...(running
      ? [
          blocks(
            'An idea run is already going for this identity. Wait for it to finish, or stop it, then start another.',
            { href: `/runs/${running}`, label: 'Open the run' }
          )
        ]
      : []),
    ...(noFacts
      ? [
          warns(
            'The knowledge base is empty and web search is not set up on this server, so the run has no facts to use and may find no ideas.',
            { href: '/identity/knowledge', label: 'Add a website or document' }
          )
        ]
      : [])
  ]
}

const named = (title: string | null) =>
  title?.trim() ? `“${title.trim()}”` : 'One of the ideas'

/** What stands in the way of writing these ideas in these formats. */
export async function writeProblems(
  actor: ActorContext,
  ideaIds: string[],
  formats: FormatId[]
): Promise<GenerationProblem[]> {
  const ids = [...new Set(ideaIds.filter(isUuid))]
  if (ids.length === 0) return [blocks('Tick at least one idea to write.')]
  if (formats.length === 0) return [blocks('Tick at least one format to write in.')]
  const [ai, ideas, existing, draftable] = await Promise.all([
    aiProblems(actor, 'write'),
    db
      .select({
        id: ideasTable.id,
        title: ideasTable.title,
        status: ideasTable.status
      })
      .from(ideasTable)
      .where(
        and(eq(ideasTable.accountId, actor.accountId), inArray(ideasTable.id, ids))
      ),
    existingPostFormats(db, ids),
    draftableFormats(actor.accountId, ids)
  ])
  const problems = [...ai]

  const off = formats.filter(f => !draftable.includes(f))
  if (off.length > 0)
    problems.push(
      blocks(
        `${off.map(f => FORMATS[f].label).join(' and ')} ${off.length === 1 ? 'is' : 'are'} turned off. Turn ${off.length === 1 ? 'it' : 'them'} on, or untick ${off.length === 1 ? 'it' : 'them'}.`,
        { href: '/identity/preferences', label: 'Open Preferences' }
      )
    )

  const gone = ids.length - ideas.length
  if (gone > 0)
    problems.push(
      blocks(
        `${gone === 1 ? 'One idea' : `${gone} ideas`} ticked no longer ${gone === 1 ? 'exists' : 'exist'}. Untick ${gone === 1 ? 'it' : 'them'}.`
      )
    )
  for (const idea of ideas) {
    if (idea.status === 'rejected') {
      problems.push(blocks(`${named(idea.title)} was rejected. Untick it.`))
      continue
    }
    if (idea.status === 'drafting') {
      problems.push(
        blocks(`${named(idea.title)} is being written already. Untick it, or wait for it.`)
      )
      continue
    }
    const left = formatsStillToDraft(formats, existing.get(idea.id) ?? [])
    if (left.length === 0)
      problems.push(
        blocks(
          `${named(idea.title)} already has a post on every platform ticked. Untick it, or tick another format.`
        )
      )
    else if (left.length < formats.length)
      problems.push(
        warns(
          `${named(idea.title)} already has a post on one of these platforms: only ${left.map(f => FORMATS[f].label).join(' and ')} is written.`
        )
      )
  }
  return problems
}

/** What stands in the way of rewriting a post. */
export async function rewriteProblems(
  actor: ActorContext,
  postId: string
): Promise<GenerationProblem[]> {
  if (!isUuid(postId)) return [blocks('This post was not found.')]
  const [ai, [post]] = await Promise.all([
    aiProblems(actor, 'rewrite'),
    db
      .select({
        ideaId: postDraftsTable.ideaId,
        platform: postDraftsTable.platform,
        postedAt: postDraftsTable.postedAt
      })
      .from(postDraftsTable)
      .where(
        and(
          eq(postDraftsTable.id, postId),
          eq(postDraftsTable.accountId, actor.accountId)
        )
      )
      .limit(1)
  ])
  if (!post) return [...ai, blocks('This post was not found.')]
  if (post.postedAt)
    return [
      ...ai,
      blocks(
        'This post is marked as posted, so its text can no longer change.'
      )
    ]
  if (!post.ideaId)
    return [
      ...ai,
      blocks('This post has no idea behind it to write again from.', {
        href: `/posts/${postId}`,
        label: 'Edit it by hand'
      })
    ]
  if (isPublishingConfigured() && (await hasLivePublication(db, postId)))
    return [
      ...ai,
      blocks(
        `This post is published on ${getPlatform(post.platform).name}, so its text can no longer change.`
      )
    ]
  return ai
}

/** The blocking problems as one error for a tool to return; null when none. */
export function refusalOf(problems: GenerationProblem[]): string | null {
  const stops = problems.filter(p => p.blocks)
  return stops.length > 0 ? stops.map(p => p.message).join(' ') : null
}
