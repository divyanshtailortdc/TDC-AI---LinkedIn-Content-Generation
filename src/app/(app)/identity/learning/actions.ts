'use server'

import { requireOwnedAccount } from '@/lib/account-guard'
import { isPlatformId } from '@/lib/formats'
import { LEARNING_PATH } from '@/lib/identity-path'
import { isUuid } from '@/lib/ids'
import { refreshLearning } from '@/lib/learning/distill'
import {
  addPreference,
  deletePreference,
  editPreference,
  resetLearning,
  setLearningEnabled,
  setPreferenceOn
} from '@/lib/learning/store'
import { PREFERENCE_CATEGORIES, type PreferenceCategory } from '@/lib/learning/types'
import { requireUser } from '@/lib/session'
import { AccountIdSchema, parseSetupPayload } from '@/lib/setup-payloads'
import { revalidatePath } from 'next/cache'

/**
 * The Learning page's changes: learning on or off, reading the latest
 * feedback now, forgetting what was learned, and the author's own say over
 * each preference (turn off, reword, delete, add). Every one checks the
 * identity is the signed-in user's.
 */

type Result = { success: true } | { success: false; error: string }

const failure = (err: unknown, fallback: string): { success: false; error: string } => ({
  success: false,
  error: err instanceof Error && err.message ? err.message : fallback
})

async function ownedAccount(userId: string, rawAccountId: unknown): Promise<string> {
  const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
  await requireOwnedAccount(userId, accountId)
  return accountId
}

function preferenceId(value: unknown): string {
  if (!isUuid(value)) throw new Error('That preference no longer exists.')
  return value
}

function category(value: unknown): PreferenceCategory {
  if (typeof value !== 'string' || !PREFERENCE_CATEGORIES.includes(value as PreferenceCategory)) {
    throw new Error('Pick what the preference is about.')
  }
  return value as PreferenceCategory
}

function platforms(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter(p => typeof p === 'string' && (isPlatformId(p) || p === 'blog')))]
}

const done = (): Result => {
  revalidatePath(LEARNING_PATH)
  return { success: true }
}

export async function setLearningOn(rawAccountId: string, enabled: boolean): Promise<Result> {
  const user = await requireUser()
  try {
    await setLearningEnabled(await ownedAccount(user.id, rawAccountId), enabled === true)
    return done()
  } catch (err) {
    return failure(err, 'Could not change learning.')
  }
}

/**
 * Reads the feedback since the last pass and learns from it now, rather
 * than on the next scheduled pass: one small model call when there is
 * feedback in words or edits to read, none otherwise.
 */
export async function learnNow(
  rawAccountId: string
): Promise<{ success: true; read: number; changed: number; note?: string } | { success: false; error: string }> {
  const user = await requireUser()
  try {
    const accountId = await ownedAccount(user.id, rawAccountId)
    const { distilled } = await refreshLearning(accountId, { force: true })
    revalidatePath(LEARNING_PATH)
    if (distilled?.error) return { success: false, error: distilled.error }
    return {
      success: true,
      read: distilled?.read ?? 0,
      changed: distilled?.changed ?? 0,
      ...(distilled?.reason === 'busy'
        ? { note: 'Learning is already running for this identity. Check back in a minute.' }
        : distilled?.reason === 'off'
          ? { note: 'Learning is off for this identity.' }
          : {})
    }
  } catch (err) {
    return failure(err, 'Could not learn from your feedback just now. Please try again.')
  }
}

export async function forgetLearning(rawAccountId: string): Promise<Result> {
  const user = await requireUser()
  try {
    await resetLearning(await ownedAccount(user.id, rawAccountId))
    return done()
  } catch (err) {
    return failure(err, 'Could not reset what was learned.')
  }
}

export async function setPreferenceFollowed(
  rawAccountId: string,
  rawId: string,
  on: boolean
): Promise<Result> {
  const user = await requireUser()
  try {
    await setPreferenceOn(await ownedAccount(user.id, rawAccountId), preferenceId(rawId), on === true)
    return done()
  } catch (err) {
    return failure(err, 'Could not change the preference.')
  }
}

export async function rewordPreference(
  rawAccountId: string,
  rawId: string,
  input: { rule: string; category: string; platforms: string[] }
): Promise<Result> {
  const user = await requireUser()
  try {
    await editPreference(await ownedAccount(user.id, rawAccountId), preferenceId(rawId), {
      rule: typeof input?.rule === 'string' ? input.rule : '',
      category: category(input?.category),
      platforms: platforms(input?.platforms)
    })
    return done()
  } catch (err) {
    return failure(err, 'Could not save the preference.')
  }
}

export async function createPreference(
  rawAccountId: string,
  input: { rule: string; category: string; platforms: string[] }
): Promise<Result> {
  const user = await requireUser()
  try {
    await addPreference(await ownedAccount(user.id, rawAccountId), {
      rule: typeof input?.rule === 'string' ? input.rule : '',
      category: category(input?.category),
      platforms: platforms(input?.platforms)
    })
    return done()
  } catch (err) {
    return failure(err, 'Could not add the preference.')
  }
}

export async function removePreference(rawAccountId: string, rawId: string): Promise<Result> {
  const user = await requireUser()
  try {
    await deletePreference(await ownedAccount(user.id, rawAccountId), preferenceId(rawId))
    return done()
  } catch (err) {
    return failure(err, 'Could not delete the preference.')
  }
}
