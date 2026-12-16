import 'server-only'

import { db } from '@/db'
import {
  accountsTable,
  goalsTable,
  learningSignalsTable,
  offeringsTable,
  preferencesTable,
  voiceConfigsTable,
  writingPreferencesTable,
  writingProfilesTable,
  type LearningSignal
} from '@/db/schema'
import { learnPreferences } from '@/lib/ai/skills/preference-learning'
import { SkillError } from '@/lib/ai/run-skill'
import { withAiSpend } from '@/lib/ai/spend'
import { EMPTY_USAGE, type CallUsage } from '@/lib/ai/usage'
import { FORMATS, isFormatId } from '@/lib/formats'
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm'
import { ensureProfile, harvestSignals, learningSince } from './harvest'
import { GENERAL_CUE, mergePreferences, type MergeSignal, type Proposal } from './merge'
import { findPatterns, type PatternEdit } from './patterns'
import { toStored } from './store'
import type { LearningSignalKind, SignalOutcome } from './types'

/**
 * Turns the identity's pending feedback into writing preferences:
 * the habits counted in code over its recent edits (./patterns), then one
 * model call for the feedback that needs reading (instructions, reasons,
 * real edits, idea verdicts), merged by the rules in ./merge. Verdicts
 * without words and typo fixes never reach the model, and nothing reaches it
 * when nothing new needs reading, so a quiet identity costs nothing.
 */

/** Feedback read per model call; the rest waits for the next pass. */
const BATCH = 24
/** Edits the patterns are counted over. */
const PATTERN_DAYS = 120
const PATTERN_EDITS = 120
/** Two distillations of one identity are at least this far apart. */
const MIN_INTERVAL_MS = 2 * 60_000
/** Feedback is distilled once this much is waiting... */
const DUE_COUNT = 3
/** ...or once the oldest has waited this long. */
const DUE_AGE_MS = 12 * 3600_000

/** Feedback the model reads; the rest is counted (verdicts) or set aside in code. */
const needsReading = (s: LearningSignal): boolean => {
  if (s.kind === 'post_approved') return false
  if (s.kind === 'post_edit' || s.kind === 'blog_edit') {
    return !!s.features && !s.features.trivial && !s.features.factual && s.features.hunks.length > 0
  }
  if (s.kind === 'post_rejected') return !!s.note?.trim()
  return true
}

/** What code decides about a signal the model does not read. */
const settledInCode = (s: LearningSignal): SignalOutcome =>
  s.features?.trivial ? 'trivial' : s.features?.factual ? 'one_off' : 'counted'

export interface DistillOutcome {
  ran: boolean
  reason?: 'off' | 'busy' | 'nothing'
  read: number
  aiCalled: boolean
  changed: number
  usage: CallUsage
  error?: string
}

/** The account's subject in words: what a counted phrase must never be. */
async function subjectText(accountId: string): Promise<string> {
  const [[account], offerings, goals] = await Promise.all([
    db
      .select({ name: accountsTable.name, company: accountsTable.company, handle: accountsTable.handle, industry: accountsTable.industry })
      .from(accountsTable)
      .where(eq(accountsTable.id, accountId)),
    db.select({ name: offeringsTable.name }).from(offeringsTable).where(eq(offeringsTable.accountId, accountId)),
    db.select({ title: goalsTable.title }).from(goalsTable).where(eq(goalsTable.accountId, accountId))
  ])
  return [account?.name, account?.company, account?.handle, account?.industry, ...offerings.map(o => o.name), ...goals.map(g => g.title)]
    .filter(Boolean)
    .join(' ')
}

/** Who the author is and where they post, for the prompt. */
async function authorLine(accountId: string) {
  const [[account], [voice], [prefs]] = await Promise.all([
    db
      .select({ name: accountsTable.name, company: accountsTable.company, userId: accountsTable.userId })
      .from(accountsTable)
      .where(eq(accountsTable.id, accountId)),
    db
      .select({ tone: voiceConfigsTable.tone, perspective: voiceConfigsTable.perspective })
      .from(voiceConfigsTable)
      .where(eq(voiceConfigsTable.accountId, accountId)),
    db
      .select({ formats: preferencesTable.enabledFormats })
      .from(preferencesTable)
      .where(eq(preferencesTable.accountId, accountId))
  ])
  const platforms = [
    ...new Set((prefs?.formats ?? ['linkedin.post']).filter(isFormatId).map(f => FORMATS[f].platform as string))
  ]
  return {
    author: account ? `${account.name}${account.company && account.company !== account.name ? ` (${account.company})` : ''}` : 'Unknown',
    userId: account?.userId ?? null,
    platforms,
    voice: voice ? `tone ${voice.tone}; writes as "${voice.perspective}"` : null
  }
}

/** Whether enough feedback waits to be worth distilling now. */
export async function distillDue(accountId: string, now = new Date()): Promise<boolean> {
  const pending = await db
    .select({
      kind: learningSignalsTable.kind,
      note: learningSignalsTable.note,
      features: learningSignalsTable.features,
      occurredAt: learningSignalsTable.occurredAt
    })
    .from(learningSignalsTable)
    .where(and(eq(learningSignalsTable.accountId, accountId), isNull(learningSignalsTable.distilledAt)))
    .limit(50)
  if (pending.length === 0) return false
  if (pending.length >= DUE_COUNT) return true
  if (pending.some(p => p.note && GENERAL_CUE.test(p.note))) return true
  const oldest = Math.min(...pending.map(p => p.occurredAt.getTime()))
  return now.getTime() - oldest >= DUE_AGE_MS
}

/**
 * Distils the identity's pending feedback. `force` (the Learning page's
 * "Learn now") skips the wait between distillations, not the claim: two at
 * once for one identity never run.
 */
export async function distillAccount(
  accountId: string,
  options: { force?: boolean; now?: Date; abortSignal?: AbortSignal } = {}
): Promise<DistillOutcome> {
  const now = options.now ?? new Date()
  const none = (reason: DistillOutcome['reason']): DistillOutcome => ({
    ran: false,
    reason,
    read: 0,
    aiCalled: false,
    changed: 0,
    usage: EMPTY_USAGE
  })
  const profile = await ensureProfile(accountId)
  if (!profile.enabled) return none('off')

  // Claim: one distillation per identity at a time, and not too often.
  const gap = options.force ? 15_000 : MIN_INTERVAL_MS
  const claimed = await db
    .update(writingProfilesTable)
    .set({ distilledAt: now, updatedAt: now })
    .where(
      and(
        eq(writingProfilesTable.accountId, accountId),
        or(
          isNull(writingProfilesTable.distilledAt),
          lt(writingProfilesTable.distilledAt, new Date(now.getTime() - gap))
        )
      )
    )
    .returning({ id: writingProfilesTable.id })
  if (claimed.length === 0) return none('busy')

  const since = await learningSince(accountId, profile.resetAt)
  const patternFrom = new Date(Math.max(since.getTime(), now.getTime() - PATTERN_DAYS * 86_400_000))
  const [pending, edits, approvals, stored, exclude] = await Promise.all([
    db
      .select()
      .from(learningSignalsTable)
      .where(
        and(
          eq(learningSignalsTable.accountId, accountId),
          isNull(learningSignalsTable.distilledAt),
          gte(learningSignalsTable.occurredAt, since)
        )
      )
      .orderBy(asc(learningSignalsTable.occurredAt))
      .limit(BATCH),
    db
      .select({
        id: learningSignalsTable.id,
        subjectId: learningSignalsTable.subjectId,
        platform: learningSignalsTable.platform,
        features: learningSignalsTable.features
      })
      .from(learningSignalsTable)
      .where(
        and(
          eq(learningSignalsTable.accountId, accountId),
          inArray(learningSignalsTable.kind, ['post_edit', 'blog_edit'] satisfies LearningSignalKind[]),
          isNotNull(learningSignalsTable.features),
          gte(learningSignalsTable.occurredAt, patternFrom)
        )
      )
      .orderBy(sql`${learningSignalsTable.occurredAt} desc`)
      .limit(PATTERN_EDITS),
    db
      .select({
        subjectId: learningSignalsTable.subjectId,
        platform: learningSignalsTable.platform,
        before: learningSignalsTable.before,
        after: learningSignalsTable.after
      })
      .from(learningSignalsTable)
      .where(
        and(
          eq(learningSignalsTable.accountId, accountId),
          eq(learningSignalsTable.kind, 'post_approved'),
          gte(learningSignalsTable.occurredAt, patternFrom)
        )
      )
      .limit(PATTERN_EDITS),
    db.select().from(writingPreferencesTable).where(eq(writingPreferencesTable.accountId, accountId)),
    subjectText(accountId)
  ])

  // Edits of one piece: the newest model version's is the one counted.
  const patternEdits: PatternEdit[] = edits
    .filter(e => e.features && e.subjectId)
    .map(e => ({ signalId: e.id, subjectId: e.subjectId!, platform: e.platform ?? 'linkedin', features: e.features! }))
  const confirmedHooks = approvals
    .filter(a => a.subjectId && a.after && a.before === a.after)
    .map(a => ({ subjectId: a.subjectId!, platform: a.platform ?? 'linkedin', hook: a.after! }))
  const patterns = findPatterns(patternEdits, { exclude, confirmedHooks })

  const toRead = pending.filter(needsReading)
  let usage: CallUsage = EMPTY_USAGE
  let error: string | undefined
  let proposals: Proposal[] = []
  const outcomes = new Map<string, SignalOutcome>()
  for (const s of pending) if (!needsReading(s)) outcomes.set(s.id, settledInCode(s))

  const existing = stored.map(toStored)
  if (toRead.length > 0) {
    const live = existing.filter(p => p.status === 'active' || p.status === 'candidate')
    const pLabel = new Map(live.map((p, i) => [`P${i + 1}`, p.id]))
    const sLabel = new Map(toRead.map((s, i) => [`S${i + 1}`, s]))
    const author = await authorLine(accountId)
    try {
      const result = await withAiSpend({ source: 'identity', accountId, userId: author.userId }, () =>
        learnPreferences(
          {
            author: author.author,
            platforms: author.platforms,
            voice: author.voice,
            known: live.map((p, i) => ({
              label: `P${i + 1}`,
              category: p.category,
              rule: p.rule,
              status: p.status,
              support: p.support
            })),
            off: existing.filter(p => p.status === 'off').map(p => p.rule),
            signals: toRead.map((s, i) => ({
              label: `S${i + 1}`,
              kind: s.kind,
              platform: s.platform,
              before: s.before,
              after: s.after,
              note: s.note,
              features: s.features
            }))
          },
          { abortSignal: options.abortSignal }
        )
      )
      usage = result.usage
      const judged = new Map<string, 'preference' | 'one_off' | 'unclear'>()
      for (const j of result.output.judgments) {
        const s = sLabel.get(j.signal.trim())
        if (s) judged.set(s.id, j.kind)
      }
      for (const s of toRead) outcomes.set(s.id, judged.get(s.id) ?? 'unclear')
      proposals = result.output.preferences.flatMap(p => {
        // Only feedback the model itself judged general can be evidence.
        const signalIds = p.evidence
          .map(label => sLabel.get(label.trim())?.id)
          .filter((id): id is string => !!id && judged.get(id) === 'preference')
        if (signalIds.length === 0) return []
        return [
          {
            existingId: (p.existing && pLabel.get(p.existing.trim())) || null,
            category: p.category,
            rule: p.rule,
            signalIds,
            explicit: p.explicit,
            surfaces: [...new Set(p.surfaces)],
            platforms: [...new Set(p.platforms.map(x => x.trim().toLowerCase()).filter(Boolean))],
            contradicts: p.contradicts.map(label => pLabel.get(label.trim())).filter((id): id is string => !!id)
          }
        ]
      })
    } catch (err) {
      if (err instanceof SkillError) usage = err.usage
      error = err instanceof Error ? err.message : String(err)
      // The feedback waits for the next pass.
      for (const s of toRead) outcomes.delete(s.id)
    }
  }

  const signalsForMerge: MergeSignal[] = toRead.map(s => ({
    id: s.id,
    kind: s.kind,
    subjectId: s.subjectId,
    note: s.note,
    before: s.kind === 'post_edit' ? s.features?.hunks[0]?.before ?? null : s.before,
    after: s.kind === 'post_edit' ? s.features?.hunks[0]?.after ?? null : s.after
  }))
  const merged = mergePreferences({ existing, proposals, patterns, signals: signalsForMerge, now })

  await db.transaction(async tx => {
    for (const row of merged.upserts) {
      const values = {
        key: row.key,
        category: row.category,
        rule: row.rule,
        origin: row.origin,
        status: row.status,
        surfaces: row.surfaces,
        platforms: row.platforms,
        data: row.data,
        evidence: row.evidence,
        support: row.support,
        contradictions: row.contradictions,
        fromWords: row.fromWords,
        userEdited: row.userEdited,
        lastEvidenceAt: row.lastEvidenceAt,
        updatedAt: now
      }
      if (row.id) {
        await tx.update(writingPreferencesTable).set(values).where(eq(writingPreferencesTable.id, row.id))
      } else {
        await tx.insert(writingPreferencesTable).values({ accountId, ...values })
      }
    }
    if (merged.deleteIds.length > 0) {
      await tx.delete(writingPreferencesTable).where(inArray(writingPreferencesTable.id, merged.deleteIds))
    }
    for (const [id, outcome] of outcomes) {
      await tx
        .update(learningSignalsTable)
        .set({ distilledAt: now, outcome, updatedAt: now })
        .where(eq(learningSignalsTable.id, id))
    }
    const changed = merged.upserts.length + merged.deleteIds.length > 0
    await tx
      .update(writingProfilesTable)
      .set({
        lastError: error ?? null,
        ...(changed ? { version: sql`${writingProfilesTable.version} + 1` } : {}),
        updatedAt: now
      })
      .where(eq(writingProfilesTable.accountId, accountId))
  })

  return {
    ran: true,
    read: outcomes.size,
    aiCalled: toRead.length > 0,
    changed: merged.upserts.length + merged.deleteIds.length,
    usage,
    ...(error ? { error } : {})
  }
}

/**
 * Reads new feedback and distils it when enough is waiting (or at once with
 * `force`). The harvest is free; only the distillation can call a model.
 */
export async function refreshLearning(
  accountId: string,
  options: { force?: boolean; now?: Date } = {}
): Promise<{ harvested: number; distilled: DistillOutcome | null }> {
  const harvested = await harvestSignals(accountId, options.now)
  const due = options.force || (await distillDue(accountId, options.now))
  return { harvested, distilled: due ? await distillAccount(accountId, options) : null }
}
