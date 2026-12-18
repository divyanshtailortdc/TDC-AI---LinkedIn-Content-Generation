import 'server-only'

import { createHash } from 'node:crypto'
import { db } from '@/db'
import {
  accountsTable,
  blogRevisionsTable,
  blogsTable,
  feedbackTable,
  ideasTable,
  learningSignalsTable,
  postDraftsTable,
  postRevisionsTable,
  writingProfilesTable,
  type NewLearningSignal
} from '@/db/schema'
import { docText } from '@/lib/blogs/doc'
import { and, eq, gt, gte, inArray, isNotNull, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { editFeatures } from './edit-features'

/**
 * Reads the author's feedback out of the tables the app already writes, into
 * learning_signals: nothing in the editor, the review buttons or the blog
 * pages calls learning, so learning can never slow or break them, and
 * feedback from before learning existed counts too.
 *
 * - an edit is the post as it stands against what the model wrote
 *   (original_hook/original_body; a rewrite resets them), one signal per
 *   model version, so autosaves and several edits read as one change;
 * - an instruction is a post or blog version saved with one;
 * - a verdict is a post approved or rejected (with its reason), an idea
 *   approved, drafted or rejected;
 * - a blog edit is the blog as it stands against the version the model last
 *   wrote (the first manual-save version after it was generated).
 *
 * Only work since the identity was last switched to another company and
 * since learning was last reset is read.
 */

/** On the first read, history this old at most. */
const FIRST_HARVEST_DAYS = 180
/** Each read looks back a little before the last one, for slow commits. */
const OVERLAP_MS = 5 * 60_000
const ROW_LIMIT = 300
const SNIPPET = 400

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12)
const postText = (hook: string, body: string) => `${hook.trim()}\n\n${body.trim()}`.trim()
const snippet = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, SNIPPET)

/** The time from which feedback counts for this identity. */
export async function learningSince(accountId: string, resetAt: Date | null): Promise<Date> {
  const [account] = await db
    .select({ contextSince: accountsTable.contextSince })
    .from(accountsTable)
    .where(eq(accountsTable.id, accountId))
  const floor = new Date(Date.now() - FIRST_HARVEST_DAYS * 86_400_000)
  return [account?.contextSince, resetAt, floor]
    .filter((d): d is Date => d instanceof Date)
    .reduce((a, b) => (a > b ? a : b))
}

/** The identity's learning row, made when first needed. */
export async function ensureProfile(accountId: string) {
  await db.insert(writingProfilesTable).values({ accountId }).onConflictDoNothing()
  const [profile] = await db
    .select()
    .from(writingProfilesTable)
    .where(eq(writingProfilesTable.accountId, accountId))
  return profile!
}

/**
 * Reads what changed since the last read into learning_signals. Free: no
 * model is called. Returns how many signals were written or updated.
 */
export async function harvestSignals(accountId: string, now = new Date()): Promise<number> {
  const profile = await ensureProfile(accountId)
  if (!profile.enabled) return 0
  const since = await learningSince(accountId, profile.resetAt)
  const from = profile.harvestedAt
    ? new Date(Math.max(profile.harvestedAt.getTime() - OVERLAP_MS, since.getTime()))
    : since

  const signals: NewLearningSignal[] = []

  // ------------------------------------------------------------ post edits
  const edited = await db
    .select({
      id: postDraftsTable.id,
      platform: postDraftsTable.platform,
      hook: postDraftsTable.hook,
      body: postDraftsTable.body,
      originalHook: postDraftsTable.originalHook,
      originalBody: postDraftsTable.originalBody,
      updatedAt: postDraftsTable.updatedAt
    })
    .from(postDraftsTable)
    .where(
      and(
        eq(postDraftsTable.accountId, accountId),
        gt(postDraftsTable.updatedAt, from),
        gte(postDraftsTable.createdAt, since),
        or(
          ne(postDraftsTable.hook, postDraftsTable.originalHook),
          ne(postDraftsTable.body, postDraftsTable.originalBody)
        )
      )
    )
    .limit(ROW_LIMIT)
  for (const d of edited) {
    const before = { hook: d.originalHook, body: d.originalBody }
    const after = { hook: d.hook, body: d.body }
    const features = editFeatures(before, after)
    signals.push({
      accountId,
      kind: 'post_edit',
      surface: 'posts',
      platform: d.platform,
      subjectId: d.id,
      dedupeKey: `post_edit:${d.id}:${hash(postText(d.originalHook, d.originalBody))}`,
      before: postText(before.hook, before.body),
      after: postText(after.hook, after.body),
      features,
      occurredAt: d.updatedAt,
      // Nothing to learn from a typo fix; it is still counted.
      ...(features.trivial ? { distilledAt: now, outcome: 'trivial' as const } : {})
    })
  }

  // ----------------------------------------------------- post instructions
  // Older version rows hold the text an instructed regenerate replaced;
  // newer ones hold the text it wrote, and the text it replaced is the
  // version it was based on.
  const baseVersion = alias(postRevisionsTable, 'base_version')
  const instructed = await db
    .select({
      id: postRevisionsTable.id,
      draftId: postRevisionsTable.draftId,
      source: postRevisionsTable.source,
      replacedBy: postRevisionsTable.replacedBy,
      instruction: postRevisionsTable.instruction,
      hook: postRevisionsTable.hook,
      body: postRevisionsTable.body,
      baseHook: baseVersion.hook,
      baseBody: baseVersion.body,
      createdAt: postRevisionsTable.createdAt,
      platform: postDraftsTable.platform
    })
    .from(postRevisionsTable)
    .innerJoin(postDraftsTable, eq(postDraftsTable.id, postRevisionsTable.draftId))
    .leftJoin(
      baseVersion,
      and(
        eq(baseVersion.draftId, postRevisionsTable.draftId),
        eq(baseVersion.number, postRevisionsTable.basedOn)
      )
    )
    .where(
      and(
        eq(postDraftsTable.accountId, accountId),
        isNotNull(postRevisionsTable.instruction),
        sql`btrim(${postRevisionsTable.instruction}) <> ''`,
        gt(postRevisionsTable.createdAt, from),
        gte(postRevisionsTable.createdAt, since)
      )
    )
    .limit(ROW_LIMIT)
  for (const r of instructed) {
    const how = r.source ?? r.replacedBy
    const part =
      how === 'regenerate_hook' ? ' (rewriting the opening only)' : how === 'regenerate_body' ? ' (rewriting the body only)' : ''
    const before =
      r.source === null
        ? postText(r.hook, r.body)
        : postText(r.baseHook ?? '', r.baseBody ?? '')
    signals.push({
      accountId,
      kind: 'post_instruction',
      surface: 'posts',
      platform: r.platform,
      subjectId: r.draftId,
      dedupeKey: `post_instruction:${r.id}`,
      before: snippet(before),
      note: `${r.instruction!.trim()}${part}`,
      occurredAt: r.createdAt
    })
  }

  // --------------------------------------------------------- post verdicts
  const decided = await db
    .select({
      id: postDraftsTable.id,
      platform: postDraftsTable.platform,
      status: postDraftsTable.status,
      hook: postDraftsTable.hook,
      body: postDraftsTable.body,
      originalHook: postDraftsTable.originalHook,
      approvedAt: postDraftsTable.approvedAt,
      updatedAt: postDraftsTable.updatedAt
    })
    .from(postDraftsTable)
    .where(
      and(
        eq(postDraftsTable.accountId, accountId),
        gte(postDraftsTable.createdAt, since),
        or(
          and(isNotNull(postDraftsTable.approvedAt), gt(postDraftsTable.approvedAt, from)),
          and(eq(postDraftsTable.status, 'rejected'), gt(postDraftsTable.updatedAt, from))
        )
      )
    )
    .limit(ROW_LIMIT)
  const rejectedIds = decided.filter(d => d.status === 'rejected').map(d => d.id)
  const reasons = rejectedIds.length
    ? await db
        .select({ draftId: feedbackTable.draftId, reason: feedbackTable.reasonText })
        .from(feedbackTable)
        .where(
          and(
            eq(feedbackTable.accountId, accountId),
            eq(feedbackTable.verdict, 'rejected'),
            inArray(feedbackTable.draftId, rejectedIds)
          )
        )
    : []
  for (const d of decided) {
    if (d.status === 'rejected') {
      const reason = reasons.find(r => r.draftId === d.id)?.reason?.trim() || null
      signals.push({
        accountId,
        kind: 'post_rejected',
        surface: 'posts',
        platform: d.platform,
        subjectId: d.id,
        dedupeKey: `post_rejected:${d.id}`,
        before: snippet(postText(d.hook, d.body)),
        note: reason,
        occurredAt: d.updatedAt,
        // A rejection without a reason says too little to distil.
        ...(reason ? {} : { distilledAt: now, outcome: 'counted' as const })
      })
    } else if (d.approvedAt) {
      signals.push({
        accountId,
        kind: 'post_approved',
        surface: 'posts',
        platform: d.platform,
        subjectId: d.id,
        dedupeKey: `post_approved:${d.id}`,
        // What the model opened with and what went out: approved as
        // written, it confirms that opening (./patterns).
        before: d.originalHook,
        after: d.hook,
        note: null,
        features: null,
        occurredAt: d.approvedAt,
        // Counted, never distilled: a verdict without words.
        distilledAt: now,
        outcome: 'counted'
      })
    }
  }

  // ---------------------------------------------------------------- ideas
  const ideas = await db
    .select({
      id: ideasTable.id,
      title: ideasTable.title,
      hook: ideasTable.hook,
      thesis: ideasTable.thesis,
      angle: ideasTable.perspectiveAngle,
      status: ideasTable.status,
      updatedAt: ideasTable.updatedAt
    })
    .from(ideasTable)
    .where(
      and(
        eq(ideasTable.accountId, accountId),
        gt(ideasTable.updatedAt, from),
        gte(ideasTable.createdAt, since),
        inArray(ideasTable.status, ['approved', 'drafted', 'rejected'])
      )
    )
    .limit(ROW_LIMIT)
  const ideaReasons = ideas.some(i => i.status === 'rejected')
    ? await db
        .select({ tags: feedbackTable.reasonTags, reason: feedbackTable.reasonText })
        .from(feedbackTable)
        .where(
          and(
            eq(feedbackTable.accountId, accountId),
            sql`${feedbackTable.reasonTags} @> '["idea_rejected"]'::jsonb`,
            gt(feedbackTable.createdAt, from)
          )
        )
    : []
  for (const i of ideas) {
    const rejected = i.status === 'rejected'
    const reason = rejected
      ? ideaReasons.find(r => (r.tags ?? []).includes(`idea:${i.id}`))?.reason?.trim() || null
      : null
    signals.push({
      accountId,
      kind: rejected ? 'idea_rejected' : 'idea_approved',
      surface: 'ideas',
      platform: null,
      subjectId: i.id,
      dedupeKey: `${rejected ? 'idea_rejected' : 'idea_approved'}:${i.id}`,
      before: snippet(`${i.title || i.hook}${i.thesis ? ` — ${i.thesis}` : ''}${i.angle ? ` [${i.angle}]` : ''}`),
      note: reason,
      occurredAt: i.updatedAt
    })
  }

  // ---------------------------------------------------- blog instructions
  const blogInstructed = await db
    .select({
      id: blogRevisionsTable.id,
      blogId: blogRevisionsTable.blogId,
      replacedBy: blogRevisionsTable.replacedBy,
      instruction: blogRevisionsTable.instruction,
      createdAt: blogRevisionsTable.createdAt,
      title: blogsTable.title
    })
    .from(blogRevisionsTable)
    .innerJoin(blogsTable, eq(blogsTable.id, blogRevisionsTable.blogId))
    .where(
      and(
        eq(blogsTable.accountId, accountId),
        isNotNull(blogRevisionsTable.instruction),
        sql`btrim(${blogRevisionsTable.instruction}) <> ''`,
        gt(blogRevisionsTable.createdAt, from),
        gte(blogRevisionsTable.createdAt, since)
      )
    )
    .limit(ROW_LIMIT)
  for (const r of blogInstructed) {
    signals.push({
      accountId,
      kind: 'blog_instruction',
      surface: 'blogs',
      platform: 'blog',
      subjectId: r.blogId,
      dedupeKey: `blog_instruction:${r.id}`,
      before: snippet(r.title),
      note: `${r.instruction!.trim()}${r.replacedBy === 'section_rewrite' ? ' (rewriting one section)' : ''}`,
      occurredAt: r.createdAt
    })
  }

  // ----------------------------------------------------------- blog edits
  const blogs = await db
    .select({
      id: blogsTable.id,
      title: blogsTable.title,
      content: blogsTable.content,
      generatedAt: blogsTable.generatedAt,
      updatedAt: blogsTable.updatedAt
    })
    .from(blogsTable)
    .where(
      and(
        eq(blogsTable.accountId, accountId),
        gt(blogsTable.updatedAt, from),
        isNotNull(blogsTable.generatedAt),
        gte(blogsTable.createdAt, since)
      )
    )
    .limit(ROW_LIMIT)
  for (const b of blogs) {
    const [modelVersion] = await db
      .select({ snapshot: blogRevisionsTable.snapshot })
      .from(blogRevisionsTable)
      .where(
        and(
          eq(blogRevisionsTable.blogId, b.id),
          eq(blogRevisionsTable.replacedBy, 'user_edit'),
          gte(blogRevisionsTable.createdAt, b.generatedAt!)
        )
      )
      .orderBy(blogRevisionsTable.number)
      .limit(1)
    if (!modelVersion) continue
    const before = { hook: modelVersion.snapshot.title, body: docText(modelVersion.snapshot.content) }
    const after = { hook: b.title, body: docText(b.content) }
    const features = editFeatures(before, after)
    signals.push({
      accountId,
      kind: 'blog_edit',
      surface: 'blogs',
      platform: 'blog',
      subjectId: b.id,
      dedupeKey: `blog_edit:${b.id}:${b.generatedAt!.getTime()}`,
      before: before.hook,
      after: after.hook,
      features,
      occurredAt: b.updatedAt,
      ...(features.trivial ? { distilledAt: now, outcome: 'trivial' as const } : {})
    })
  }

  // ---------------------------------------------------------------- write
  for (let i = 0; i < signals.length; i += 100) {
    const batch = signals.slice(i, i + 100)
    await db
      .insert(learningSignalsTable)
      .values(batch)
      .onConflictDoUpdate({
        target: [learningSignalsTable.accountId, learningSignalsTable.dedupeKey],
        set: {
          before: sql`excluded."before"`,
          after: sql`excluded."after"`,
          note: sql`excluded."note"`,
          features: sql`excluded."features"`,
          occurredAt: sql`excluded."occurred_at"`,
          // Changed feedback (a post edited further, a reason added later)
          // is distilled again; the same feedback read again is not.
          distilledAt: sql`case when "learning_signals"."after" is distinct from excluded."after" or "learning_signals"."note" is distinct from excluded."note" then excluded."distilled_at" else "learning_signals"."distilled_at" end`,
          outcome: sql`case when "learning_signals"."after" is distinct from excluded."after" or "learning_signals"."note" is distinct from excluded."note" then excluded."outcome" else "learning_signals"."outcome" end`,
          updatedAt: now
        }
      })
  }
  await db
    .update(writingProfilesTable)
    .set({ harvestedAt: now, updatedAt: now })
    .where(eq(writingProfilesTable.accountId, accountId))
  return signals.length
}
