import { createHash } from 'node:crypto'
import type { GenerationContext } from '@/lib/ai/context-blocks'
import { goalServes, type PlatformId } from '@/lib/formats'
import type { Region } from '@/lib/ai/region'
import {
  LINKEDIN_INSIGHTS_TTL_MS,
  LINKEDIN_REFRESH_STALE_MS,
  type LinkedInInsightStatus,
  type LinkedInInsightsStaleness
} from './types'

/**
 * Pure cache-key, expiration, and staleness logic for linkedin_insights.
 * No DB or network access so unit tests exercise every branch deterministically.
 */

const normalize = (value: string | null | undefined): string =>
  (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

const sortedNormalized = (values: Array<string | null | undefined>): string[] =>
  values.map(normalize).filter(Boolean).sort()

/**
 * Returns true strictly for LinkedIn-only ideation runs.
 * Multi-platform runs (e.g. LinkedIn + X) and non-LinkedIn runs return false.
 */
export function isLinkedInOnlyRun(platformIds: readonly PlatformId[]): boolean {
  return platformIds.length === 1 && platformIds[0] === 'linkedin'
}

/**
 * Deterministic SHA-256 hash of the identity inputs that steer LinkedIn research.
 * Any meaningful change to the business profile, offerings, target audiences,
 * region, active LinkedIn goals, or active Knowledge Base invalidates the cache.
 */
export function computeLinkedInContextHash(
  ctx: Pick<
    GenerationContext,
    'account' | 'offerings' | 'audiences' | 'goals' | 'knowledgeDocs'
  >,
  region?: Region | null
): string {
  const linkedinGoals = ctx.goals
    .filter(g => g.isActive && goalServes(g, 'linkedin'))
    .map(g => ({
      title: normalize(g.title),
      objective: normalize(g.objective),
      keyMessage: normalize(g.keyMessage)
    }))
    .sort((a, b) => a.title.localeCompare(b.title))

  const offerings = ctx.offerings
    .filter(o => o.isActive)
    .map(o => ({
      name: normalize(o.name),
      summary: normalize(o.description).slice(0, 160)
    }))
    .sort((a, b) => a.name.localeCompare(b.name))

  const audiences = ctx.audiences
    .map(a => ({
      name: normalize(a.name),
      jobTitles: sortedNormalized(a.jobTitles ?? []),
      industries: sortedNormalized(a.industries ?? []),
      pains: sortedNormalized(a.painPoints ?? [])
    }))
    .sort((a, b) => a.name.localeCompare(b.name))

  const knowledgeDocs = ctx.knowledgeDocs
    .map(d => `${normalize(d.title)}:${d.updatedAt instanceof Date ? d.updatedAt.toISOString().slice(0, 10) : ''}`)
    .sort()

  const payload = {
    v: 1,
    account: {
      name: normalize(ctx.account.name),
      company: normalize(ctx.account.company),
      accountType: normalize(ctx.account.accountType),
      industry: normalize(ctx.account.industry),
      headline: normalize(ctx.account.headline),
      bio: normalize(ctx.account.bio).slice(0, 300),
      websiteUrl: normalize(ctx.account.websiteUrl)
    },
    region: region?.code ?? null,
    offerings,
    audiences,
    linkedinGoals,
    knowledgeDocs
  }

  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export interface LinkedInCacheRowLike {
  status: LinkedInInsightStatus
  contextHash: string | null
  startedAt: Date | null
  fetchedAt: Date | null
  expiresAt: Date | null
  hasBrief: boolean
}

/**
 * Evaluates whether an identity's cached LinkedIn research row is fresh,
 * currently refreshing, expired, invalidated by context changes, or missing.
 */
export function evaluateLinkedInInsightsStaleness(
  row: LinkedInCacheRowLike | null | undefined,
  currentContextHash: string,
  now: Date = new Date()
): LinkedInInsightsStaleness {
  if (!row) {
    return {
      isStale: true,
      reason: 'missing',
      expiresAt: null,
      fetchedAt: null,
      ageMs: null
    }
  }

  const ageMs = row.fetchedAt ? Math.max(0, now.getTime() - row.fetchedAt.getTime()) : null

  if (row.status === 'refreshing') {
    const lockAge = row.startedAt ? now.getTime() - row.startedAt.getTime() : Infinity
    if (lockAge < LINKEDIN_REFRESH_STALE_MS) {
      return {
        isStale: false,
        reason: 'refreshing',
        expiresAt: row.expiresAt,
        fetchedAt: row.fetchedAt,
        ageMs
      }
    }
    return {
      isStale: true,
      reason: 'stale_lock',
      expiresAt: row.expiresAt,
      fetchedAt: row.fetchedAt,
      ageMs
    }
  }

  if (!row.hasBrief || row.status === 'idle') {
    return {
      isStale: true,
      reason: row.status === 'failed' ? 'failed' : 'missing',
      expiresAt: row.expiresAt,
      fetchedAt: row.fetchedAt,
      ageMs
    }
  }

  if (row.status === 'failed') {
    return {
      isStale: true,
      reason: 'failed',
      expiresAt: row.expiresAt,
      fetchedAt: row.fetchedAt,
      ageMs
    }
  }

  if (!row.contextHash || row.contextHash !== currentContextHash) {
    return {
      isStale: true,
      reason: 'context_changed',
      expiresAt: row.expiresAt,
      fetchedAt: row.fetchedAt,
      ageMs
    }
  }

  if (!row.expiresAt || now.getTime() >= row.expiresAt.getTime()) {
    return {
      isStale: true,
      reason: 'expired',
      expiresAt: row.expiresAt,
      fetchedAt: row.fetchedAt,
      ageMs
    }
  }

  return {
    isStale: false,
    reason: 'fresh',
    expiresAt: row.expiresAt,
    fetchedAt: row.fetchedAt,
    ageMs
  }
}

/** Computes the cache expiration timestamp from a completion time. */
export function computeExpiresAt(
  fetchedAt: Date,
  ttlMs: number = LINKEDIN_INSIGHTS_TTL_MS
): Date {
  return new Date(fetchedAt.getTime() + ttlMs)
}
