'use server'

import { db } from '@/db'
import { postDraftsTable } from '@/db/schema'
import { requireOwnedAccount } from '@/lib/account-guard'
import { cleanFormats, FORMATS, formatOf, isPlatformId } from '@/lib/formats'
import { requireIdentityId } from '@/lib/identity'
import { isUuid } from '@/lib/ids'
import { rankPosts } from '@/lib/performance/analyze'
import { learnFromPerformance } from '@/lib/performance/learn'
import { MANUAL_METRIC_FIELDS, parseMetricInput, type ManualMetricField } from '@/lib/performance/numbers'
import { PERFORMANCE_PATH } from '@/lib/performance/path'
import {
  loadPostingTime,
  postingTimeSuggestion,
  type PostingTimeSuggestion
} from '@/lib/performance/posting-time'
import {
  createIdeaFromOwnPost,
  REPEAT_MODES,
  RepeatPostError,
  type RepeatMode
} from '@/lib/performance/repeat'
import { loadPerformancePosts, saveManualResults, setLessonOff } from '@/lib/performance/store'
import { PUBLISHED_PATH } from '@/lib/published-content'
import { publishDeps } from '@/lib/publishing/config'
import { collectPostMetrics } from '@/lib/publishing/metrics-sync'
import { requireUser } from '@/lib/session'
import { AccountIdSchema, parseSetupPayload } from '@/lib/setup-payloads'
import { eq } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { enqueueDrafting } from '~/jobs/drafting-queue'
import { claimDraftSelection } from '~/lib/ai/pipeline/draft-selection'
import { settleRunAfterDrafting } from '~/lib/ai/pipeline/drafting-run'
import { SkillError } from '~/lib/ai/run-skill'
import { withAiSpend } from '~/lib/ai/spend'

/**
 * Post performance: results typed in for a published post, reading results
 * from Buffer now, learning again, and turning a lesson off or on. Every one
 * checks the identity is the signed-in user's.
 */

type Failure = { success: false; error: string }

const failure = (err: unknown, fallback: string): Failure => ({
  success: false,
  error: err instanceof Error && err.message ? err.message : fallback
})

async function ownedAccount(userId: string, rawAccountId: unknown): Promise<string> {
  const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
  await requireOwnedAccount(userId, accountId)
  return accountId
}

const refresh = () => {
  revalidatePath(PERFORMANCE_PATH)
  revalidatePath(PUBLISHED_PATH)
}

/** Learns again after the response, so the page is quick and the lessons follow. */
const learnSoon = (accountId: string) =>
  after(async () => {
    try {
      await learnFromPerformance(accountId)
    } catch (err) {
      console.error(`Performance learning failed for ${accountId}:`, err)
    }
  })

/**
 * Saves the results typed in for a published post (blank fields stay empty;
 * all blank removes them). Accepts "1,200" and "1.2k".
 */
export async function savePostResults(
  rawAccountId: string,
  rawPostId: string,
  rawValues: Record<string, unknown>,
  rawNotes?: string | null
): Promise<{ success: true; cleared: boolean } | Failure> {
  const user = await requireUser()
  try {
    const accountId = await ownedAccount(user.id, rawAccountId)
    if (!isUuid(rawPostId)) throw new Error('Post not found.')
    const values = {} as Partial<Record<ManualMetricField, number | null>>
    for (const field of MANUAL_METRIC_FIELDS) {
      values[field] = parseMetricInput(rawValues?.[field])
    }
    const outcome = await saveManualResults(db, {
      accountId,
      postId: rawPostId,
      values,
      notes: typeof rawNotes === 'string' ? rawNotes : null
    })
    learnSoon(accountId)
    refresh()
    return { success: true, cleared: outcome === 'cleared' }
  } catch (err) {
    return failure(err, 'Could not save the results.')
  }
}

/**
 * Reads the latest results of the identity's published posts from Buffer
 * now (posts read in the last day are skipped), then learns again.
 */
export async function fetchResultsNow(
  rawAccountId: string
): Promise<{ success: true; saved: number; refused: number; checked: number } | Failure> {
  const user = await requireUser()
  try {
    const accountId = await ownedAccount(user.id, rawAccountId)
    const deps = publishDeps()
    if (!deps) throw new Error('Publishing is not set up on this server, so results cannot be read automatically. Enter them by hand.')
    const read = await collectPostMetrics(deps, { accountId, limit: 60 })
    await learnFromPerformance(accountId)
    refresh()
    return { success: true, saved: read.saved, refused: read.refused, checked: read.checked }
  } catch (err) {
    return failure(err, 'Could not read the results.')
  }
}

/**
 * Draws the lessons again from the current results, for one platform or
 * all: asks the model even when the best and weakest posts are unchanged.
 */
export async function learnAgain(
  rawAccountId: string,
  rawPlatform?: string | null
): Promise<{ success: true; lessons: number; note: string | null } | Failure> {
  const user = await requireUser()
  try {
    const accountId = await ownedAccount(user.id, rawAccountId)
    const platform = rawPlatform && isPlatformId(rawPlatform) ? rawPlatform : undefined
    const results = await learnFromPerformance(accountId, { platform, force: true })
    refresh()
    const failed = results.find(r => r.error)
    if (failed) throw new Error(failed.error)
    const lessons = results.reduce((n, r) => n + r.lessons, 0)
    const note = results.every(r => r.status === 'not_enough')
      ? 'There are not yet enough posts with results, with some clearly better and some clearly worse than usual, to learn from.'
      : null
    return { success: true, lessons, note }
  } catch (err) {
    return failure(err, 'Could not learn from the results.')
  }
}

/** Turns a lesson off (never followed or proposed again) or back on. */
export async function setLessonFollowed(
  rawAccountId: string,
  rawPlatform: string,
  lessonId: string,
  followed: boolean
): Promise<{ success: true } | Failure> {
  const user = await requireUser()
  try {
    const accountId = await ownedAccount(user.id, rawAccountId)
    if (!isPlatformId(rawPlatform) || typeof lessonId !== 'string' || !/^[0-9a-f]{12}$/.test(lessonId)) {
      throw new Error('That lesson no longer exists.')
    }
    const ok = await setLessonOff(db, { accountId, platform: rawPlatform, lessonId, off: followed !== true })
    if (!ok) throw new Error('That lesson no longer exists.')
    refresh()
    return { success: true }
  } catch (err) {
    return failure(err, 'Could not change the lesson.')
  }
}

/**
 * When to schedule a post: the next moment its platform's posts do best for
 * its identity (src/lib/performance/timing.ts). Null while the results do not
 * say clearly, and for a post that is not the user's.
 */
export async function suggestPostingTime(rawPostId: string): Promise<PostingTimeSuggestion | null> {
  const user = await requireUser()
  if (!isUuid(rawPostId)) return null
  try {
    const [post] = await db
      .select({ accountId: postDraftsTable.accountId, formatId: postDraftsTable.formatId })
      .from(postDraftsTable)
      .where(eq(postDraftsTable.id, rawPostId))
      .limit(1)
    if (!post) return null
    await requireOwnedAccount(user.id, post.accountId)
    const platform = FORMATS[formatOf(post.formatId)].platform
    return postingTimeSuggestion(await loadPostingTime(db, post.accountId, platform))
  } catch (err) {
    console.error('Suggesting a posting time failed:', err)
    return null
  }
}

/** The same, for one platform of the active identity: auto-publishing's daily time. */
export async function suggestPlatformPostingTime(rawPlatform: string): Promise<PostingTimeSuggestion | null> {
  await requireUser()
  if (!isPlatformId(rawPlatform)) return null
  try {
    const accountId = await requireIdentityId()
    return postingTimeSuggestion(await loadPostingTime(db, accountId, rawPlatform))
  } catch (err) {
    console.error('Suggesting a posting time failed:', err)
    return null
  }
}

/**
 * "More like this" on a published post: an approved idea for a new post
 * built the same way ('like'), or for the same post on other platforms
 * ('adapt'), and its posts queued, as Create posts does. Answers once they
 * are being written.
 */
export async function writeMoreLikeThis(input: {
  accountId: string
  postId: string
  mode: string
  formats: string[]
}): Promise<{ success: true; title: string } | Failure> {
  const user = await requireUser()
  try {
    const accountId = await ownedAccount(user.id, input?.accountId)
    if (!isUuid(input?.postId)) return { success: false, error: 'That post was not found.' }
    const mode = (REPEAT_MODES as readonly string[]).includes(input?.mode) ? (input.mode as RepeatMode) : null
    if (!mode) return { success: false, error: 'Choose what to write.' }

    // How it did, worked out here, for the model to hear.
    const { posts } = await loadPerformancePosts(db, accountId)
    const own = posts.find(p => p.id === input.postId)
    const relative = own
      ? (rankPosts(posts.filter(p => p.platform === own.platform)).ranked.find(r => r.postId === own.id)?.relative ?? null)
      : null

    const { ideaId, title } = await withAiSpend({ source: 'posts', accountId, userId: user.id }, () =>
      createIdeaFromOwnPost({
        accountId,
        postId: input.postId,
        mode,
        formats: cleanFormats(input?.formats),
        relative
      })
    )
    const outcome = await claimDraftSelection(db, { accountId, ideaIds: [ideaId] }, { settleRun: settleRunAfterDrafting })
    after(() => enqueueDrafting(outcome.claimed).catch(err => console.error('Drafting failed:', err)))
    revalidatePath('/ideas')
    revalidatePath('/posts')
    if (outcome.queued === 0) {
      return { success: false, error: 'The idea was saved, but its post could not be started. Create it from Ideas.' }
    }
    return { success: true, title }
  } catch (err) {
    if (err instanceof RepeatPostError) return { success: false, error: err.message }
    if (err instanceof SkillError) {
      if (err.reason === 'spend_limit') return { success: false, error: err.message }
      if (err.reason === 'not_configured') {
        return { success: false, error: 'AI is not configured. Set ANTHROPIC_API_KEY or AI_GATEWAY_API_KEY to write posts.' }
      }
      if (err.reason === 'timeout') return { success: false, error: 'That took too long. Please try again.' }
    }
    console.error('More like this could not be started:', err)
    return failure(null, 'The post could not be started. Please try again.')
  }
}
