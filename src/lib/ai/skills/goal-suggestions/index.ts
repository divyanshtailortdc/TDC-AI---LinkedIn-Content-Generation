import 'server-only'

import { renderSkillsBlock, type SkillTarget } from '@/lib/skill-library'
import { styleMixFor, type GenerationContext } from '../../context'
import { platformOf } from '../../context-blocks'
import { runSkill } from '../../run-skill'
import { collectAllowedUrls, keepValidSuggestions } from './guard'
import { buildPrompt, goalProfile, INSTRUCTIONS, profileShowsPosts } from './prompt'
import { objectivesFor } from '@/lib/goal-objectives'
import { GoalSuggestionsModelSchema, type GoalSuggestion } from './schema'

export type { GoalSuggestion } from './schema'

/** The user is waiting on a button; past this, retrying beats waiting. */
const MODEL_TIMEOUT_MS = 60_000

/** A problem the user can act on; its message is safe to show as is. */
export class GoalSuggestionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GoalSuggestionError'
  }
}

/**
 * The identity's skills a goal suggestion follows: those for ideas, which
 * goals steer, on the platforms the identity posts on.
 */
export function goalSkillTarget(ctx: GenerationContext): SkillTarget {
  const platforms = ctx.prefs.channels?.platforms ?? []
  return {
    contentTypes: ['ideas'],
    platforms: platforms.length > 0 ? platforms : [platformOf(ctx).id]
  }
}

/**
 * Skill: the account's saved profile (offerings, audience) in, a few
 * goals out. Nothing is written: the user picks one, it fills the New Goal
 * form, and only Save creates it. The skills picked for it (ctx.skills,
 * loaded by the caller) are followed where they bear on goals.
 */
export async function suggestGoals(
  ctx: GenerationContext
): Promise<GoalSuggestion[]> {
  if (
    ctx.offerings.length === 0 &&
    ctx.audiences.length === 0 &&
    !ctx.account.bio
  ) {
    throw new GoalSuggestionError(
      'Add your offerings and audience to the profile first, so suggestions have something to build on.'
    )
  }

  // Links the user saved themselves; anything else the model writes is dropped.
  const allowedUrls = collectAllowedUrls({
    websiteUrl: ctx.account.websiteUrl,
    bio: ctx.account.bio,
    offerings: ctx.offerings
  })
  const existingGoals = ctx.goals.map(g => g.title.trim()).filter(Boolean)
  const style = styleMixFor(ctx)
  const objectives = objectivesFor(style)

  const { output } = await runSkill({
    stage: 'identity_setup',
    instructions: INSTRUCTIONS,
    prompt: buildPrompt({
      profile: goalProfile(ctx),
      existingGoals,
      allowedUrls: [...allowedUrls.values()],
      objectives,
      style,
      learned: profileShowsPosts(ctx),
      skills: renderSkillsBlock(ctx.skills, goalSkillTarget(ctx))
    }),
    schema: GoalSuggestionsModelSchema,
    timeoutMs: MODEL_TIMEOUT_MS,
    maxRetries: 1
  })

  return keepValidSuggestions(output, { allowedUrls, existingGoals, objectives })
}
