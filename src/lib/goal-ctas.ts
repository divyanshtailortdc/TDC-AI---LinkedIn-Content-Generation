import type { GoalCta } from '@/db/schema'

export type { GoalCta }

/**
 * A goal's calls to action: what readers are asked to do, each with the page
 * it leads to. A goal can have several (a call, a guide, a webinar); a post
 * ends on one, the one its argument leads to, and carries that one's link.
 * Pure, so the goal form and the prompts share it.
 */

/** The most calls to action one goal keeps. */
export const MAX_GOAL_CTAS = 5

/**
 * Trimmed, without empty rows or repeats (the same step with the same link),
 * at most MAX_GOAL_CTAS. A link with no step is kept: "share this page".
 */
export function cleanGoalCtas(
  ctas: ReadonlyArray<{ action?: string | null; url?: string | null }> | null | undefined
): GoalCta[] {
  const seen = new Set<string>()
  const kept: GoalCta[] = []
  for (const cta of ctas ?? []) {
    const action = (cta?.action ?? '').trim()
    const url = (cta?.url ?? '').trim() || null
    if (!action && !url) continue
    const key = `${action.toLowerCase()}\n${url ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    kept.push({ action, url })
    if (kept.length >= MAX_GOAL_CTAS) break
  }
  return kept
}

/** One call to action as a list, for the places that suggest a single one. */
export function singleGoalCta(
  action: string | null | undefined,
  url: string | null | undefined
): GoalCta[] {
  return cleanGoalCtas([{ action, url }])
}

/**
 * A goal's calls to action. A goal row always has `ctas`; a goal an older
 * idea kept (GoalSnapshot) may have only the one call to action of the time.
 */
export function goalCtasOf(
  goal:
    | {
        ctas?: GoalCta[] | null
        desiredAction?: string | null
        targetUrl?: string | null
      }
    | null
    | undefined
): GoalCta[] {
  if (!goal) return []
  if (Array.isArray(goal.ctas)) return cleanGoalCtas(goal.ctas)
  return singleGoalCta(goal.desiredAction, goal.targetUrl)
}

/** The steps a goal asks of readers, without their links. */
export const goalActionsOf = (goal: Parameters<typeof goalCtasOf>[0]) =>
  goalCtasOf(goal)
    .map(cta => cta.action)
    .filter(Boolean)

/** The links of a goal's calls to action, without repeats. */
export const goalLinksOf = (goal: Parameters<typeof goalCtasOf>[0]) =>
  Array.from(
    new Set(
      goalCtasOf(goal)
        .map(cta => cta.url)
        .filter((url): url is string => Boolean(url))
    )
  )

/**
 * The steps in one line, for a prompt field that names what readers should
 * do: "Book a call; or download the guide". Null when there are none.
 */
export function goalActionText(goal: Parameters<typeof goalCtasOf>[0]): string | null {
  const actions = goalActionsOf(goal)
  return actions.length > 0 ? actions.join('; or ') : null
}

/** A call to action as a prompt shows it: the step, then its link. */
export function describeGoalCta(cta: GoalCta, withLink = true): string {
  const link = withLink && cta.url ? cta.url : null
  if (!cta.action) return link ? `Point readers to ${link}` : ''
  return link ? `${cta.action} (link: ${link})` : cta.action
}
