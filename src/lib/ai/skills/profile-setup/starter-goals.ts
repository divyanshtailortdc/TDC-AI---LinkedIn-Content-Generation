import { mixOf, type ContentStyle } from '@/lib/formats/styles'
import { isGoalObjective, objectivesFor } from '@/lib/goal-objectives'
import { hasGoalTitle } from '@/lib/goal-titles'
import type { PlatformId } from '@/lib/platforms'
import { buildGoalPayload } from '@/lib/settings-merge'
import { normalizeUrlForCompare } from '@/lib/urls'
import { figureChecker } from './research'
import type { IdentitySetupSuggestions, StarterGoal } from './schema'

/**
 * The goals a new identity is created with, from the same setup call that
 * writes its profile: the main goal (`suggestions.goals`, already checked by
 * the guard) and the model's `moreGoals`, checked here the way the main one
 * is. Nothing here calls a model; the Goals page's "Suggest goals" stays for
 * later.
 */

/** As many as "Suggest goals" offers at once. */
export const MAX_STARTER_GOALS = 3

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

export function buildStarterGoals(
  raw: unknown,
  suggestions: IdentitySetupSuggestions,
  context: {
    /** The links the user wrote: the only ones a goal may point to. */
    providedUrls: string[]
    /** The user's words and the pages read: every figure must be in them. */
    figureCorpus: string
    /** Where they post, with the style picked for each. */
    platforms: PlatformId[]
    styles: Partial<Record<PlatformId, ContentStyle>>
  }
): StarterGoal[] {
  const goals: StarterGoal[] = []
  const main = buildGoalPayload(suggestions.goals)
  if ('payload' in main) goals.push(main.payload)

  const allowedUrls = new Map(
    context.providedUrls.map(url => [normalizeUrlForCompare(url), url])
  )
  // Lead generation on a fun-only identity is dropped, as Suggest goals does.
  const objectives = objectivesFor(
    mixOf(
      context.platforms
        .map(p => context.styles[p])
        .filter((s): s is ContentStyle => Boolean(s))
    )
  )
  const unbacked = figureChecker(context.figureCorpus)
  const more = (raw as { moreGoals?: unknown } | null)?.moreGoals
  for (const item of Array.isArray(more) ? more : []) {
    if (goals.length >= MAX_STARTER_GOALS) break
    const goal = (item ?? {}) as Record<string, unknown>
    const title = text(goal.title, 200)
    const keyMessage = text(goal.keyMessage, 1000)
    const desiredAction = text(goal.desiredAction, 500)
    if (!title || !keyMessage) continue
    if (!isGoalObjective(goal.objectiveType)) continue
    if (!objectives.includes(goal.objectiveType)) continue
    if (
      hasGoalTitle(
        goals.map(g => g.title),
        title
      )
    )
      continue
    // A figure the user never gave is invented; the goal is left out.
    if (unbacked(`${title} ${keyMessage} ${desiredAction}`).length > 0) continue
    const url = text(goal.targetUrl, 2000)
    const targetUrl = url
      ? allowedUrls.get(normalizeUrlForCompare(url))
      : undefined
    // Only some of the platforms they post on; all of them is no scope.
    const scoped = Array.isArray(goal.platforms)
      ? context.platforms.filter(p => (goal.platforms as unknown[]).includes(p))
      : []
    goals.push({
      title,
      objectiveType: goal.objectiveType,
      keyMessage,
      desiredAction: desiredAction || undefined,
      targetUrl,
      linkStrategy: 'first_comment',
      platforms: scoped.length < context.platforms.length ? scoped : []
    })
  }
  return goals
}
