import { createHash } from 'node:crypto'
import {
  COMPETITOR_MANUAL_COOLDOWN_MS,
  COMPETITOR_MAX_RETRIES,
  COMPETITOR_REFRESH_STALE_MS,
  COMPETITOR_RETRY_BASE_MS,
  type CompetitorInsightStatus,
  type CompetitorProfileLink
} from './types'

/**
 * Pure scheduling logic for competitor research: when a refresh is due, how
 * failures are retried, and whether the brief still matches the configured
 * competitors. No DB or network, so tests cover every branch.
 */

type HashableCompetitor = {
  id: string
  name: string
  websiteUrl: string | null
  profiles: CompetitorProfileLink[]
  notes?: string | null
}

const norm = (s: string | null | undefined) =>
  (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

/**
 * SHA-256 of what was configured: names, sites, profiles and notes. A brief
 * made for another set is out of date.
 */
export function computeCompetitorsHash(
  competitors: HashableCompetitor[]
): string {
  const payload = competitors
    .map(c => ({
      id: c.id,
      name: norm(c.name),
      site: norm(c.websiteUrl),
      profiles: c.profiles.map(p => `${p.platform}:${norm(p.url)}`).sort(),
      notes: norm(c.notes).slice(0, 200)
    }))
    .sort((a, b) => a.id.localeCompare(b.id))
  return createHash('sha256')
    .update(JSON.stringify({ v: 1, payload }))
    .digest('hex')
}

export interface CompetitorRowState {
  status: CompetitorInsightStatus
  competitorsHash: string | null
  startedAt: Date | null
  fetchedAt: Date | null
  expiresAt: Date | null
  /** Failed attempts since the last success. */
  attempts: number
  /** When the last attempt ended (success or failure). */
  updatedAt: Date | null
  requestedAt: Date | null
  hasBrief: boolean
}

export type RefreshDecision =
  | {
      due: true
      reason:
        'never' | 'requested' | 'expired' | 'changed' | 'retry' | 'stale_lock'
    }
  | {
      due: false
      reason:
        | 'disabled'
        | 'no_competitors'
        | 'running'
        | 'fresh'
        | 'backoff'
        | 'retries_exhausted'
    }

/** Backoff before automatic retry number `attempts` (1-based): 30 min, 60 min, 120 min. */
export function retryDelayMs(attempts: number): number {
  return COMPETITOR_RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1)
}

export function isRunning(
  row: Pick<CompetitorRowState, 'status' | 'startedAt'> | null,
  now: Date
): boolean {
  return Boolean(
    row &&
    row.status === 'refreshing' &&
    row.startedAt &&
    now.getTime() - row.startedAt.getTime() < COMPETITOR_REFRESH_STALE_MS
  )
}

/**
 * Whether the background pass should research this identity now. Turning
 * the capability off, or having no competitors, always stops it.
 */
export function refreshDecision(input: {
  enabled: boolean
  competitorCount: number
  currentHash: string
  row: CompetitorRowState | null
  refreshDays: number
  now: Date
}): RefreshDecision {
  const { row, now } = input
  if (!input.enabled) return { due: false, reason: 'disabled' }
  if (input.competitorCount === 0)
    return { due: false, reason: 'no_competitors' }
  if (!row) return { due: true, reason: 'never' }
  if (row.status === 'refreshing') {
    if (isRunning(row, now)) return { due: false, reason: 'running' }
    if (row.attempts >= COMPETITOR_MAX_RETRIES) {
      // Killed every time: wait for the next scheduled period, as a failure does.
      const last = row.startedAt ?? row.updatedAt
      return last &&
        now.getTime() - last.getTime() < input.refreshDays * 86_400_000
        ? { due: false, reason: 'retries_exhausted' }
        : { due: true, reason: 'stale_lock' }
    }
    return { due: true, reason: 'stale_lock' }
  }
  // Requested after the last refresh started (or before any ever ran).
  if (row.requestedAt && (!row.startedAt || row.requestedAt > row.startedAt)) {
    return { due: true, reason: 'requested' }
  }
  if (row.status === 'failed') {
    if (row.attempts >= COMPETITOR_MAX_RETRIES) {
      // Retries are used up: wait for the next scheduled period from the last attempt.
      const last = row.updatedAt ?? row.startedAt
      const periodMs = input.refreshDays * 86_400_000
      return last && now.getTime() - last.getTime() >= periodMs
        ? { due: true, reason: 'retry' }
        : { due: false, reason: 'retries_exhausted' }
    }
    const last = row.updatedAt ?? row.startedAt
    return !last || now.getTime() - last.getTime() >= retryDelayMs(row.attempts)
      ? { due: true, reason: 'retry' }
      : { due: false, reason: 'backoff' }
  }
  if (!row.hasBrief || row.status === 'idle')
    return { due: true, reason: 'never' }
  if (row.competitorsHash !== input.currentHash)
    return { due: true, reason: 'changed' }
  if (!row.expiresAt || now.getTime() >= row.expiresAt.getTime())
    return { due: true, reason: 'expired' }
  return { due: false, reason: 'fresh' }
}

/**
 * Whether "Refresh now" may start: never while one runs, and not again
 * within a few minutes of the last finished refresh.
 */
export function manualRefreshAllowed(
  row: CompetitorRowState | null,
  now: Date
): { allowed: true } | { allowed: false; reason: string } {
  if (isRunning(row, now))
    return { allowed: false, reason: 'Research is already running.' }
  if (
    row?.status === 'ready' &&
    row.fetchedAt &&
    now.getTime() - row.fetchedAt.getTime() < COMPETITOR_MANUAL_COOLDOWN_MS
  ) {
    return {
      allowed: false,
      reason: 'Research finished a few minutes ago. Try again shortly.'
    }
  }
  return { allowed: true }
}

/** The next scheduled refresh after a success. */
export function nextRefreshAt(fetchedAt: Date, refreshDays: number): Date {
  return new Date(fetchedAt.getTime() + refreshDays * 86_400_000)
}

/**
 * One competitor's research state: in the current brief and unchanged since
 * (researched), added or edited after it (pending), or never researched.
 */
export function competitorResearchStatus(
  competitor: { id: string; updatedAt: Date },
  brief: { competitorIds: string[]; fetchedAt: Date | null } | null
): 'researched' | 'pending' | 'never' {
  if (!brief?.fetchedAt) return 'never'
  if (!brief.competitorIds.includes(competitor.id)) return 'pending'
  return competitor.updatedAt.getTime() > brief.fetchedAt.getTime()
    ? 'pending'
    : 'researched'
}
