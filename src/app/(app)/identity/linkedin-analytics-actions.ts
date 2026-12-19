'use server'

import { db } from '@/db'
import { requireOwnedAccount } from '@/lib/account-guard'
import {
  loadAndAnalyzeLinkedIn,
  upsertManualLinkedInMetrics
} from '@/lib/linkedin-analytics/store'
import type { LinkedInAnalyticsReport } from '@/lib/linkedin-analytics/types'
import { requireUser } from '@/lib/session'
import { AccountIdSchema, parseSetupPayload } from '@/lib/setup-payloads'
import { z } from 'zod'

/**
 * Authenticated Server Actions for Phase 2 LinkedIn Analytics & manual metrics.
 * Every action checks requireUser() before any try block.
 */

const ManualMetricsSchema = z.object({
  publicationId: z.string().uuid(),
  draftId: z.string().uuid().nullable().optional(),
  impressions: z.union([z.number(), z.string(), z.null()]).optional(),
  reactions: z.union([z.number(), z.string(), z.null()]).optional(),
  comments: z.union([z.number(), z.string(), z.null()]).optional(),
  shares: z.union([z.number(), z.string(), z.null()]).optional(),
  notes: z.string().max(500).nullable().optional()
})

type Result<T> = ({ success: true } & T) | { success: false; error: string }

const failure = (error: unknown, fallback: string) => ({
  success: false as const,
  error: error instanceof Error ? error.message : fallback
})

export async function getLinkedInAnalyticsAction(
  rawAccountId: string
): Promise<Result<{ report: LinkedInAnalyticsReport }>> {
  const user = await requireUser()
  try {
    const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
    await requireOwnedAccount(user.id, accountId)
    const report = await loadAndAnalyzeLinkedIn(db, accountId)
    return { success: true, report }
  } catch (error) {
    return failure(error, 'LinkedIn analytics could not be loaded.')
  }
}

export async function saveLinkedInPostMetricsAction(
  rawAccountId: string,
  rawMetrics: unknown
): Promise<Result<{ report: LinkedInAnalyticsReport }>> {
  const user = await requireUser()
  try {
    const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
    await requireOwnedAccount(user.id, accountId)
    const parsed = ManualMetricsSchema.parse(rawMetrics)
    await upsertManualLinkedInMetrics(db, {
      accountId,
      publicationId: parsed.publicationId,
      draftId: parsed.draftId ?? null,
      impressions: parsed.impressions,
      reactions: parsed.reactions,
      comments: parsed.comments,
      shares: parsed.shares,
      notes: parsed.notes ?? null
    })
    const report = await loadAndAnalyzeLinkedIn(db, accountId)
    return { success: true, report }
  } catch (error) {
    return failure(error, 'Post metrics could not be saved.')
  }
}
