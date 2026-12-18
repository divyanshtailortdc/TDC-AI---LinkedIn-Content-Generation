import 'server-only'

import { db } from '@/db'
import {
  accountsTable,
  postDraftsTable,
  postRevisionsTable,
  learningSignalsTable,
  writingPreferencesTable,
  writingProfilesTable,
  type WritingPreference
} from '@/db/schema'
import { and, desc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { forgetLearned } from './forget'
import { learningMetrics, type LearningMetrics } from './metrics'
import { cleanRule, type StoredPreference } from './merge'
import {
  PREFERENCE_CATEGORIES,
  type LearnedRule,
  type LearningContext,
  type LearningSurface,
  type PreferenceCategory
} from './types'

/**
 * The identity's learning as generation and the Learning page read and
 * change it. Reading never throws: a database without the learning tables
 * (a migration not applied yet) gives prompts nothing learned, as before.
 */

/** Undistilled feedback in words shown softly to prompts: this recent, at most this many. */
const RECENT_DAYS = 30
const RECENT_LIMIT = 6

export const toStored = (row: WritingPreference): StoredPreference => ({
  id: row.id,
  key: row.key,
  category: row.category,
  rule: row.rule,
  origin: row.origin,
  status: row.status,
  surfaces: row.surfaces ?? [],
  platforms: row.platforms ?? [],
  data: row.data ?? {},
  evidence: row.evidence ?? { signals: [], subjects: [], examples: [] },
  support: row.support,
  contradictions: row.contradictions,
  fromWords: row.fromWords,
  userEdited: row.userEdited,
  lastEvidenceAt: row.lastEvidenceAt,
  createdAt: row.createdAt
})

const toRule = (row: WritingPreference): LearnedRule => ({
  id: row.id,
  category: row.category,
  rule: row.rule,
  origin: row.origin,
  status: row.status,
  surfaces: row.surfaces ?? [],
  platforms: row.platforms ?? [],
  support: row.support,
  fromWords: row.fromWords,
  data: row.data ?? {}
})

let warned = false

/** What prompts read: the preferences in use and recent feedback not distilled yet. */
export async function loadLearningContext(accountId: string): Promise<LearningContext | undefined> {
  try {
    const [[profile], rows, recent] = await Promise.all([
      db.select().from(writingProfilesTable).where(eq(writingProfilesTable.accountId, accountId)),
      db
        .select()
        .from(writingPreferencesTable)
        .where(
          and(
            eq(writingPreferencesTable.accountId, accountId),
            inArray(writingPreferencesTable.status, ['active', 'candidate'])
          )
        )
        .orderBy(desc(writingPreferencesTable.support), desc(writingPreferencesTable.updatedAt)),
      db
        .select({
          kind: learningSignalsTable.kind,
          note: learningSignalsTable.note,
          surface: learningSignalsTable.surface,
          platform: learningSignalsTable.platform,
          occurredAt: learningSignalsTable.occurredAt
        })
        .from(learningSignalsTable)
        .where(
          and(
            eq(learningSignalsTable.accountId, accountId),
            isNull(learningSignalsTable.distilledAt),
            isNotNull(learningSignalsTable.note),
            gte(learningSignalsTable.occurredAt, new Date(Date.now() - RECENT_DAYS * 86_400_000))
          )
        )
        .orderBy(desc(learningSignalsTable.occurredAt))
        .limit(RECENT_LIMIT)
    ])
    const enabled = profile?.enabled ?? true
    const since = profile?.resetAt
    return {
      enabled,
      version: profile?.version ?? 0,
      rules: rows.map(toRule),
      recent: recent
        .filter(r => r.note && (!since || r.occurredAt >= since))
        .map(r => ({ kind: r.kind, note: r.note!, surface: r.surface as LearningSurface, platform: r.platform }))
    }
  } catch (err) {
    if (!warned) {
      warned = true
      console.warn('Learned preferences could not be loaded; prompts carry none:', err)
    }
    return undefined
  }
}

// ---------------------------------------------------------------------------
// The Learning page
// ---------------------------------------------------------------------------

export async function listPreferences(accountId: string): Promise<WritingPreference[]> {
  return db
    .select()
    .from(writingPreferencesTable)
    .where(eq(writingPreferencesTable.accountId, accountId))
    .orderBy(desc(writingPreferencesTable.support), desc(writingPreferencesTable.updatedAt))
}

async function bumpVersion(accountId: string, tx: Pick<typeof db, 'insert'> = db) {
  await tx
    .insert(writingProfilesTable)
    .values({ accountId, version: 1 })
    .onConflictDoUpdate({
      target: writingProfilesTable.accountId,
      set: { version: sql`${writingProfilesTable.version} + 1`, updatedAt: new Date() }
    })
}

async function ownPreference(accountId: string, id: string) {
  const [row] = await db
    .select()
    .from(writingPreferencesTable)
    .where(and(eq(writingPreferencesTable.id, id), eq(writingPreferencesTable.accountId, accountId)))
  if (!row) throw new Error('That preference no longer exists.')
  return row
}

/** Turns a preference off (never followed or proposed again) or back on. */
export async function setPreferenceOn(accountId: string, id: string, on: boolean) {
  await ownPreference(accountId, id)
  await db
    .update(writingPreferencesTable)
    .set({ status: on ? 'active' : 'off', updatedAt: new Date() })
    .where(eq(writingPreferencesTable.id, id))
  await bumpVersion(accountId)
}

/** The author's own wording: followed as written, never changed by learning. */
export async function editPreference(
  accountId: string,
  id: string,
  input: { rule: string; category?: PreferenceCategory; platforms?: string[] }
) {
  const row = await ownPreference(accountId, id)
  const rule = cleanRule(input.rule)
  if (!rule) throw new Error('Write the preference as one instruction, 8 to 220 characters, without links.')
  await db
    .update(writingPreferencesTable)
    .set({
      rule,
      category: input.category && PREFERENCE_CATEGORIES.includes(input.category) ? input.category : row.category,
      platforms: input.platforms ?? row.platforms,
      userEdited: true,
      status: 'active',
      updatedAt: new Date()
    })
    .where(eq(writingPreferencesTable.id, id))
  await bumpVersion(accountId)
}

export async function addPreference(
  accountId: string,
  input: { rule: string; category: PreferenceCategory; platforms: string[] }
) {
  const rule = cleanRule(input.rule)
  if (!rule) throw new Error('Write the preference as one instruction, 8 to 220 characters, without links.')
  if (!PREFERENCE_CATEGORIES.includes(input.category)) throw new Error('Pick what the preference is about.')
  await db.insert(writingPreferencesTable).values({
    accountId,
    category: input.category,
    rule,
    origin: 'user',
    status: 'active',
    platforms: input.platforms,
    userEdited: true,
    support: 0,
    lastEvidenceAt: new Date()
  })
  await bumpVersion(accountId)
}

export async function deletePreference(accountId: string, id: string) {
  await ownPreference(accountId, id)
  await db.delete(writingPreferencesTable).where(eq(writingPreferencesTable.id, id))
  await bumpVersion(accountId)
}

export async function setLearningEnabled(accountId: string, enabled: boolean) {
  await db
    .insert(writingProfilesTable)
    .values({ accountId, enabled })
    .onConflictDoUpdate({
      target: writingProfilesTable.accountId,
      set: { enabled, version: sql`${writingProfilesTable.version} + 1`, updatedAt: new Date() }
    })
}

/**
 * Forgets what was learned: every learned and counted preference goes, and
 * feedback from before now is never read again. What the author wrote
 * themselves stays.
 */
export async function resetLearning(accountId: string) {
  await db.transaction(tx => forgetLearned(tx, accountId))
}

/** How far back the Learning page measures outcomes. */
const METRICS_DAYS = 120
const METRICS_POSTS = 200

/**
 * The Learning page's measures (./metrics) from the identity's posts of the
 * last METRICS_DAYS since its last switch of company.
 */
export async function loadLearningMetrics(accountId: string): Promise<LearningMetrics> {
  const [account] = await db
    .select({
      name: accountsTable.name,
      company: accountsTable.company,
      contextSince: accountsTable.contextSince
    })
    .from(accountsTable)
    .where(eq(accountsTable.id, accountId))
  const floor = Date.now() - METRICS_DAYS * 86_400_000
  const since = new Date(Math.max(floor, account?.contextSince?.getTime() ?? 0))
  const posts = await db
    .select({
      id: postDraftsTable.id,
      ideaId: postDraftsTable.ideaId,
      hook: postDraftsTable.hook,
      body: postDraftsTable.body,
      originalHook: postDraftsTable.originalHook,
      originalBody: postDraftsTable.originalBody,
      status: postDraftsTable.status,
      approvedAt: postDraftsTable.approvedAt,
      postedAt: postDraftsTable.postedAt,
      guidance: postDraftsTable.guidance
    })
    .from(postDraftsTable)
    .where(and(eq(postDraftsTable.accountId, accountId), gte(postDraftsTable.createdAt, since)))
    .orderBy(desc(postDraftsTable.createdAt))
    .limit(METRICS_POSTS)
  const ids = posts.map(p => p.id)
  const rewrites =
    ids.length === 0
      ? []
      : await db
          .select({ draftId: postRevisionsTable.draftId, n: sql<number>`count(*)::int` })
          .from(postRevisionsTable)
          .where(
            and(
              inArray(postRevisionsTable.draftId, ids),
              // Newer versions say how they were made; older ones what
              // replaced them.
              sql`coalesce(${postRevisionsTable.source}, ${postRevisionsTable.replacedBy}) like 'regenerate%'`,
              isNotNull(postRevisionsTable.instruction)
            )
          )
          .groupBy(postRevisionsTable.draftId)
  const rewritesOf = new Map(rewrites.map(r => [r.draftId, r.n]))
  return learningMetrics(
    posts.map(p => ({
      ideaId: p.ideaId,
      hook: p.hook,
      body: p.body,
      originalHook: p.originalHook,
      originalBody: p.originalBody,
      status: p.status,
      approved: Boolean(p.approvedAt || p.postedAt),
      guidance: p.guidance ?? null,
      rewriteRequests: rewritesOf.get(p.id) ?? 0
    })),
    { exclude: [account?.name, account?.company].filter(Boolean).join(' ') }
  )
}

/** Where learning stands for the Learning page: on or off, when it last ran, what waits. */
export interface LearningOverview {
  enabled: boolean
  harvestedAt: Date | null
  distilledAt: Date | null
  lastError: string | null
  /** Feedback read from the app but not learned from yet. */
  waiting: number
  /** Feedback learned from, by what it was judged to be. */
  outcomes: Partial<Record<string, number>>
}

export async function loadLearningOverview(accountId: string): Promise<LearningOverview> {
  const [[profile], counts] = await Promise.all([
    db
      .select()
      .from(writingProfilesTable)
      .where(eq(writingProfilesTable.accountId, accountId)),
    db
      .select({
        outcome: learningSignalsTable.outcome,
        pending: sql<boolean>`${learningSignalsTable.distilledAt} is null`,
        n: sql<number>`count(*)::int`
      })
      .from(learningSignalsTable)
      .where(eq(learningSignalsTable.accountId, accountId))
      .groupBy(learningSignalsTable.outcome, sql`${learningSignalsTable.distilledAt} is null`)
  ])
  const outcomes: Partial<Record<string, number>> = {}
  let waiting = 0
  for (const row of counts) {
    if (row.pending) waiting += row.n
    else if (row.outcome) outcomes[row.outcome] = (outcomes[row.outcome] ?? 0) + row.n
  }
  return {
    enabled: profile?.enabled ?? true,
    harvestedAt: profile?.harvestedAt ?? null,
    distilledAt: profile?.distilledAt ?? null,
    lastError: profile?.lastError ?? null,
    waiting,
    outcomes
  }
}
