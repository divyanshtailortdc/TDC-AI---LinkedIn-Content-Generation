import 'server-only'

import { db } from '@/db'
import {
  accountsTable,
  blogsTable,
  ideasTable,
  postDraftsTable,
  type Idea
} from '@/db/schema'
import { getEmbeddingModel } from '@/lib/ai'
import { loadAiSkills } from '@/lib/ai-skills/server'
import { loadGenerationContext, loadIdeaContext } from '@/lib/ai/context'
import type { GenerationContext } from '@/lib/ai/context-blocks'
import { embedValues } from '@/lib/ai/embed'
import { recheckPostText } from '@/lib/ai/pipeline/post-recheck'
import { closestEarlier, ideaMeaningText } from '@/lib/ai/semantic-repeats'
import { analyzeIdeaGaps, analyzePostGaps } from '@/lib/ai/skills/content-gaps'
import { withAiSpend } from '@/lib/ai/spend'
import { renderCompetitorGapBlock } from '@/lib/competitors/render'
import { loadCompetitorIntel } from '@/lib/competitors/views'
import { formatOf, FORMATS, PLATFORMS as PLATFORM_INFO } from '@/lib/formats'
import type { LintFinding } from '@/lib/lint/run-linter'
import { createVersion, lockPost } from '@/lib/post-revisions'
import { assertPostChangeable } from '@/lib/publishing/post-lock'
import { and, desc, eq, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { applyGapEdit, GapEditError, type GapPostText } from './apply'
import {
  finalizeIdeaGaps,
  finalizePostGaps,
  hashIdeaText,
  hashPostText
} from './guard'
import type {
  GapEdit,
  GapEditField,
  IdeaGapAnalysis,
  PostGapAnalysis
} from './types'

/**
 * The Content Gap Finder's server side: loads the idea or post (only the
 * identity's own), runs the analysis with what the identity knows, checks
 * it in code (./guard) and stores it. Analysing never changes the idea or
 * the post; only Apply (applyPostGap) changes the post, on the user's click.
 */

export class GapFinderError extends Error {}

const EMBED_TIMEOUT_MS = 20_000
const MAX_EARLIER_POSTS = 8

async function requireGapFinder(accountId: string) {
  const skills = await loadAiSkills(accountId)
  if (!skills.content_gap_finder.enabled) {
    throw new GapFinderError(
      'The Content Gap Finder is turned off for this identity. Turn it on in Settings → Configurations.'
    )
  }
  return skills
}

/** Facts and figures a suggestion may reuse: the identity's own details and its knowledge base. */
function allowedFacts(ctx: GenerationContext, evidence: string[] = []): string {
  return [
    ctx.account.bio,
    ctx.account.headline,
    ...ctx.offerings.map(o => `${o.name} ${o.description ?? ''}`),
    ...ctx.knowledgeDocs.slice(0, 20).map(d => d.summary ?? ''),
    ...evidence
  ]
    .filter(Boolean)
    .join('\n')
}

const firstSentence = (text: string) =>
  text.split(/(?<=[.!?])\s+|\n+/)[0]?.trim() ?? ''

/** Made after the identity's last company switch, as the ideation history reads it. */
const sinceSwitch = (column: AnyPgColumn, accountId: string): SQL =>
  sql`${column} >= coalesce((select ${accountsTable.contextSince} from ${accountsTable} where ${accountsTable.id} = ${accountId}), '-infinity'::timestamptz)`

/**
 * The work this idea could repeat: ideas, stand-alone posts and blogs made
 * before it (since the last company switch), not counting its own run's other
 * ideas, rejected ideas, or blogs written from it.
 */
async function loadEarlierWork(
  accountId: string,
  idea: Pick<Idea, 'id' | 'runId' | 'createdAt'>
): Promise<Array<{ title: string; thesis: string }>> {
  const [ideas, posts, blogs] = await Promise.all([
    db
      .select({
        title: ideasTable.title,
        hook: ideasTable.hook,
        thesis: ideasTable.thesis
      })
      .from(ideasTable)
      .where(
        and(
          eq(ideasTable.accountId, accountId),
          ne(ideasTable.id, idea.id),
          lt(ideasTable.createdAt, idea.createdAt),
          ne(ideasTable.status, 'rejected'),
          idea.runId
            ? or(isNull(ideasTable.runId), ne(ideasTable.runId, idea.runId))
            : undefined,
          sinceSwitch(ideasTable.createdAt, accountId)
        )
      )
      .orderBy(desc(ideasTable.createdAt))
      .limit(150),
    db
      .select({ hook: postDraftsTable.hook, body: postDraftsTable.body })
      .from(postDraftsTable)
      .where(
        and(
          eq(postDraftsTable.accountId, accountId),
          isNull(postDraftsTable.ideaId),
          ne(postDraftsTable.status, 'rejected'),
          lt(postDraftsTable.createdAt, idea.createdAt),
          sinceSwitch(postDraftsTable.createdAt, accountId)
        )
      )
      .orderBy(desc(postDraftsTable.createdAt))
      .limit(40),
    db
      .select({
        title: blogsTable.title,
        description: blogsTable.metaDescription
      })
      .from(blogsTable)
      .where(
        and(
          eq(blogsTable.accountId, accountId),
          or(isNull(blogsTable.ideaId), ne(blogsTable.ideaId, idea.id)),
          lt(blogsTable.createdAt, idea.createdAt),
          sinceSwitch(blogsTable.createdAt, accountId)
        )
      )
      .orderBy(desc(blogsTable.createdAt))
      .limit(30)
  ])
  return [
    ...ideas.map(i => ({ title: i.title || i.hook, thesis: i.thesis || '' })),
    ...posts.map(p => ({
      title: p.hook.trim(),
      thesis: firstSentence(p.body)
    })),
    ...blogs
      .filter(b => b.title.trim())
      .map(b => ({ title: b.title, thesis: b.description }))
  ].filter(item => item.title.trim())
}

/** The closest earlier work by meaning, measured; null without an embedding model or on failure. */
async function measureClosest(
  accountId: string,
  idea: Pick<Idea, 'id' | 'runId' | 'createdAt'>,
  item: { title: string; thesis: string }
): Promise<{ title: string; similarity: number } | null> {
  const handle = getEmbeddingModel()
  if (!handle) return null
  try {
    const earlier = (await loadEarlierWork(accountId, idea)).filter(
      e => !(e.title === item.title && e.thesis === item.thesis)
    )
    if (earlier.length === 0) return null
    const vectors = await embedValues(
      handle,
      [ideaMeaningText(item), ...earlier.map(ideaMeaningText)],
      { abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS) }
    )
    const best = closestEarlier([vectors[0]!], vectors.slice(1))[0]
    return best
      ? {
          title: earlier[best.index]!.title,
          similarity: Math.round(best.similarity * 100) / 100
        }
      : null
  } catch (err) {
    console.warn('Could not measure how close an idea is to earlier work:', err)
    return null
  }
}

export async function analyzeIdeaForAccount(
  accountId: string,
  ideaId: string
): Promise<IdeaGapAnalysis> {
  const skills = await requireGapFinder(accountId)
  const idea = await db.query.ideasTable.findFirst({
    where: and(eq(ideasTable.id, ideaId), eq(ideasTable.accountId, accountId))
  })
  if (!idea) throw new GapFinderError('That idea was deleted. Reload the page.')

  return withAiSpend({ source: 'runs', accountId }, async () => {
    const [ctx, intel, closest] = await Promise.all([
      loadIdeaContext(idea),
      loadCompetitorIntel(accountId, skills),
      measureClosest(accountId, idea, {
        title: idea.title || idea.hook,
        thesis: idea.thesis || ''
      })
    ])
    const evidence = Array.isArray(idea.supportingEvidence)
      ? (
          idea.supportingEvidence as Array<{
            claim?: string
            sourceTitle?: string
          }>
        )
          .filter(e => e?.claim)
          .map(e => `${e.claim}${e.sourceTitle ? ` (${e.sourceTitle})` : ''}`)
      : []
    const competitorBlock = renderCompetitorGapBlock(intel)
    const { output, modelUsed } = await analyzeIdeaGaps({
      ctx,
      idea: {
        title: idea.title || idea.hook,
        thesis: idea.thesis || '',
        angle: idea.angle || '',
        hookConcept: idea.hookConcept || '',
        coreArgument: idea.coreArgument || '',
        audienceTakeaway: idea.audienceTakeaway || '',
        whyNow: idea.whyNow || '',
        evidence
      },
      platforms: [
        ...new Set(
          idea.targetFormats.map(
            f => PLATFORM_INFO[FORMATS[formatOf(f)].platform].label
          )
        )
      ],
      closestEarlier: closest,
      recentTitles: ctx.history.ideas
        .filter(i => i.title && i.title !== idea.title)
        .slice(0, 12)
        .map(i => i.title),
      competitorBlock
    })
    const analysis: IdeaGapAnalysis = {
      version: 1,
      analyzedAt: new Date().toISOString(),
      contentHash: hashIdeaText(idea),
      result: finalizeIdeaGaps(output, {
        closestEarlier: closest,
        competitorIntelUsed: Boolean(competitorBlock)
      }),
      modelUsed,
      competitorIntelAt: competitorBlock && intel ? intel.fetchedAt : null
    }
    await db
      .update(ideasTable)
      .set({ gapAnalysis: analysis })
      .where(
        and(eq(ideasTable.id, idea.id), eq(ideasTable.accountId, accountId))
      )
    return analysis
  })
}

/** Earlier posts in the same format, newest first, without this post or its own idea's other versions. */
function earlierPostsOf(
  ctx: GenerationContext,
  post: {
    id: string
    ideaId: string | null
    platform: string
    formatId: string
  }
): string[] {
  const drafts =
    post.platform === 'linkedin'
      ? ctx.history.drafts
      : (ctx.history.otherDrafts ?? []).filter(
          d => d.formatId === post.formatId
        )
  return drafts
    .filter(
      d =>
        d.id !== post.id &&
        (!post.ideaId || d.ideaId !== post.ideaId) &&
        d.status !== 'rejected'
    )
    .slice(0, MAX_EARLIER_POSTS)
    .map(
      d =>
        `${d.hook.trim()}${d.body ? ` — ${firstSentence(d.body).slice(0, 160)}` : ''}`
    )
}

export async function analyzePostForAccount(
  accountId: string,
  postId: string
): Promise<PostGapAnalysis> {
  const skills = await requireGapFinder(accountId)
  const post = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, postId),
      eq(postDraftsTable.accountId, accountId)
    )
  })
  if (!post) throw new GapFinderError('That post was deleted. Reload the page.')
  const idea = post.ideaId
    ? await db.query.ideasTable.findFirst({
        where: and(
          eq(ideasTable.id, post.ideaId),
          eq(ideasTable.accountId, accountId)
        )
      })
    : null
  const formatId = formatOf(post.formatId)

  return withAiSpend(
    { source: 'posts', accountId, draftId: post.id },
    async () => {
      const [ctx, intel] = await Promise.all([
        idea
          ? loadIdeaContext(idea, { platform: post.platform })
          : loadGenerationContext(accountId, { platform: post.platform }),
        loadCompetitorIntel(accountId, skills)
      ])
      const competitorBlock = renderCompetitorGapBlock(intel)
      const text = {
        hook: post.hook || '',
        body: post.body || '',
        firstComment: post.firstComment || ''
      }
      const evidence = Array.isArray(idea?.supportingEvidence)
        ? (idea!.supportingEvidence as Array<{ claim?: string }>)
            .map(e => e?.claim ?? '')
            .filter(Boolean)
        : []
      const { output, modelUsed } = await analyzePostGaps({
        ctx,
        formatId,
        post: { ...text, cta: post.cta ?? null },
        earlierPosts: earlierPostsOf(ctx, {
          id: post.id,
          ideaId: post.ideaId,
          platform: post.platform,
          formatId
        }),
        competitorBlock,
        today: new Date().toISOString().slice(0, 10)
      })
      const analysis: PostGapAnalysis = {
        version: 1,
        analyzedAt: new Date().toISOString(),
        contentHash: hashPostText({ ...text, cta: post.cta }),
        platform: post.platform,
        formatId,
        result: finalizePostGaps(output, text, {
          allowedCorpus: allowedFacts(ctx, evidence),
          competitorIntelUsed: Boolean(competitorBlock)
        }),
        applied: [],
        modelUsed,
        competitorIntelAt: competitorBlock && intel ? intel.fetchedAt : null
      }
      await db
        .update(postDraftsTable)
        .set({ gapAnalysis: analysis })
        .where(
          and(
            eq(postDraftsTable.id, post.id),
            eq(postDraftsTable.accountId, accountId)
          )
        )
      return analysis
    }
  )
}

/** The post's text after Apply, as saved. */
export interface AppliedPostGap {
  hook: string
  body: string
  firstComment: string
  charCount: number
  lintFindings: LintFinding[]
  /** Where the change was made, to point the user at it. */
  field: GapEditField
  versionNumber: number
  analysis: PostGapAnalysis
}

/**
 * The written text that the author's own edits are measured against
 * (original_hook/original_body), with the same suggestion applied, so the
 * AI-written change is never read as the author's edit. Left as it was when
 * the passage is not in it exactly once (the author rewrote that part), or
 * for the first comment, which is not measured.
 */
function originalsAfterGap(
  post: { originalHook: string | null; originalBody: string | null },
  edit: GapEdit
): { originalHook?: string; originalBody?: string } {
  if (edit.field === 'first_comment') return {}
  const key = edit.field === 'hook' ? 'originalHook' : 'originalBody'
  const original = post[key]
  if (original === null) return {}
  try {
    const moved = applyGapEdit(
      { hook: original, body: original, firstComment: '' },
      edit
    )
    return { [key]: edit.field === 'hook' ? moved.hook : moved.body }
  } catch {
    return {}
  }
}

/**
 * Applies one suggestion to the post and saves it as a new version, put in
 * use, as an edit is; the version it was made to stays as it was. Refused when the post changed since the analysis (the suggestion could
 * land in the wrong place), or when it can no longer change (published).
 */
export async function applyPostGap(
  accountId: string,
  postId: string,
  gapId: string
): Promise<AppliedPostGap> {
  await requireGapFinder(accountId)
  const post = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, postId),
      eq(postDraftsTable.accountId, accountId)
    )
  })
  if (!post) throw new GapFinderError('That post was deleted. Reload the page.')
  const { analysis, current } = postAnalysisState(post)
  const gap = analysis?.result.gaps.find(g => g.id === gapId)
  if (!analysis || !gap?.edit || gap.needsAuthorInput) {
    throw new GapFinderError('That suggestion can’t be applied. Check again.')
  }
  if (analysis.applied.includes(gapId)) {
    throw new GapFinderError('That suggestion is already applied.')
  }
  if (!current) {
    throw new GapFinderError(
      'The post changed since this check. Check again first.'
    )
  }
  const before: GapPostText = {
    hook: post.hook || '',
    body: post.body || '',
    firstComment: post.firstComment || ''
  }
  let next: GapPostText
  try {
    next = applyGapEdit(before, gap.edit)
  } catch (err) {
    if (err instanceof GapEditError) throw new GapFinderError(err.message)
    throw err
  }
  const { charCount, lintFindings } = await recheckPostText(post, {
    hook: next.hook,
    body: next.body,
    cta: post.cta,
    firstComment: next.firstComment || null,
    hashtags: post.hashtags ?? [],
    payload: post.payload ?? null
  })

  return db.transaction(async tx => {
    const locked = await lockPost(tx, postId)
    if (!locked || locked.accountId !== accountId) {
      throw new GapFinderError('That post was deleted. Reload the page.')
    }
    // Changed while the checks ran: the edit was made to the old text.
    if (
      (locked.hook || '') !== before.hook ||
      (locked.body || '') !== before.body ||
      (locked.firstComment || '') !== before.firstComment ||
      (locked.cta ?? '') !== (post.cta ?? '') ||
      locked.versionNumber !== post.versionNumber
    ) {
      throw new GapFinderError(
        'The post changed since this check. Check again first.'
      )
    }
    await assertPostChangeable(locked, tx)
    const nextAnalysis: PostGapAnalysis = {
      ...analysis,
      applied: [...analysis.applied, gapId],
      contentHash: hashPostText({ ...next, cta: locked.cta })
    }
    const text = {
      hook: next.hook,
      body: next.body,
      firstComment: next.firstComment || null
    }
    const versionNumber = await createVersion(
      tx,
      locked,
      {
        ...text,
        cta: locked.cta,
        hashtags: locked.hashtags ?? [],
        payload: locked.payload ?? null,
        charCount,
        skillsUsed: locked.skillsUsed ?? null
      },
      { source: 'user_edit' }
    )
    await tx
      .update(postDraftsTable)
      .set({
        ...text,
        ...originalsAfterGap(locked, gap.edit!),
        charCount,
        lintFindings,
        editedBody: next.body,
        versionNumber,
        gapAnalysis: nextAnalysis,
        updatedAt: new Date()
      })
      .where(eq(postDraftsTable.id, postId))
    return {
      ...next,
      charCount,
      lintFindings,
      field: gap.edit!.field,
      versionNumber,
      analysis: nextAnalysis
    }
  })
}

/** The stored analysis and whether the post still has the text it was made for. */
export function postAnalysisState(post: {
  hook: string | null
  body: string | null
  cta: string | null
  firstComment: string | null
  gapAnalysis: PostGapAnalysis | null
}): { analysis: PostGapAnalysis | null; current: boolean } {
  const analysis = post.gapAnalysis ?? null
  if (!analysis) return { analysis: null, current: false }
  const hash = hashPostText({
    hook: post.hook || '',
    body: post.body || '',
    cta: post.cta,
    firstComment: post.firstComment || ''
  })
  return { analysis, current: hash === analysis.contentHash }
}
