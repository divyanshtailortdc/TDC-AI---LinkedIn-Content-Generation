'use server'

import { db } from '@/db'
import { requireOwnedAccount } from '@/lib/account-guard'
import {
  getLinkedInInsightsView,
  refreshLinkedInInsights,
  type RefreshOutcome
} from '@/lib/linkedin-insights/refresh'
import { invalidateLinkedInInsights } from '@/lib/linkedin-insights/store'
import type { LinkedInInsightsView } from '@/lib/linkedin-insights/types'
import { requireUser } from '@/lib/session'
import { AccountIdSchema, parseSetupPayload } from '@/lib/setup-payloads'

/**
 * Authenticated Server Actions for LinkedIn Research & Content Intelligence
 * (src/lib/linkedin-insights). Every action checks requireUser() before any
 * try block and enforces identity ownership via requireOwnedAccount().
 */

type Result<T> = ({ success: true } & T) | { success: false; error: string }

const failure = (error: unknown, fallback: string) => ({
  success: false as const,
  error: error instanceof Error ? error.message : fallback
})

/** Reads the identity's cached LinkedIn research brief, sources, and staleness status. */
export async function getLinkedInInsights(
  rawAccountId: string
): Promise<Result<{ view: LinkedInInsightsView }>> {
  const user = await requireUser()
  try {
    const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
    await requireOwnedAccount(user.id, accountId)
    return {
      success: true,
      view: await getLinkedInInsightsView(accountId)
    }
  } catch (error) {
    return failure(error, 'LinkedIn research insights could not be loaded.')
  }
}

/**
 * Refreshes LinkedIn research on demand for an owned identity.
 * When `force` is false (default), fresh cached insights are returned without
 * making Serper, Jina, or AI calls. When `force` is true, a new refresh runs
 * immediately unless another refresh is already in flight.
 */
export async function refreshLinkedInInsightsAction(
  rawAccountId: string,
  options?: { force?: boolean }
): Promise<Result<{ outcome: RefreshOutcome['status']; view: LinkedInInsightsView; error?: string }>> {
  const user = await requireUser()
  try {
    const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
    await requireOwnedAccount(user.id, accountId)
    const result = await refreshLinkedInInsights(accountId, {
      force: Boolean(options?.force),
      spendSource: 'identity'
    })
    if (result.status === 'failed') {
      return {
        success: false,
        error: result.error
      }
    }
    return {
      success: true,
      outcome: result.status,
      view: result.view
    }
  } catch (error) {
    return failure(error, 'LinkedIn research refresh could not be started.')
  }
}

/**
 * Invalidates an owned identity's cached LinkedIn research so the next check
 * or LinkedIn-only ideation run triggers a refresh. Existing brief data stays
 * visible until replaced by a successful refresh.
 */
export async function invalidateLinkedInInsightsAction(
  rawAccountId: string
): Promise<Result<{ invalidated: boolean; view: LinkedInInsightsView }>> {
  const user = await requireUser()
  try {
    const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
    await requireOwnedAccount(user.id, accountId)
    const invalidated = await invalidateLinkedInInsights(db, accountId)
    return {
      success: true,
      invalidated,
      view: await getLinkedInInsightsView(accountId)
    }
  } catch (error) {
    return failure(error, 'LinkedIn research cache could not be invalidated.')
  }
}
