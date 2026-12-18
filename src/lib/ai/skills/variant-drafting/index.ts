import 'server-only'

import type { Idea } from '@/db/schema'
import { FORMATS, type FormatId } from '@/lib/formats'
import { maxHashtagsOf, tidyPostText } from '@/lib/post-tidy'
import type { GenerationContext } from '../../context'
import { runSkill, SkillError } from '../../run-skill'
import type { CallUsage } from '../../usage'
import { splitForCache } from '../../cache-breakpoints'
import { withoutRepeatedHook } from '../post-drafting/guard'
import { fromVersionsOf } from '../shared/picked-versions'
import { GOAL_HEADING } from '../post-drafting/prompt'
import {
  buildFormatPrompt,
  buildIdeaBlock,
  buildRegeneratePrompt,
  buildRevisionPrompt,
  buildSharedInstructions,
  styleOfFormat,
  type ApprovedSibling,
  type MediaPlan
} from './prompt'
import type { RegenerateRequest } from '../post-drafting'
import { toVariantDraft, VariantOutputSchema, type VariantDraft } from './schema'

export type { ApprovedSibling, MediaPlan } from './prompt'

export type { VariantDraft } from './schema'

/** As for LinkedIn drafting: a bound on one call, retries included. */
const DRAFTING_TIMEOUT_MS = 120_000

/** A post with nothing to open on, or a thread too short to be one, is unusable. */
export function isCompleteVariant(formatId: FormatId, draft: VariantDraft): boolean {
  if (!draft.hook.trim()) return false
  const spec = FORMATS[formatId]
  if (spec.structure === 'single') return true
  // A thread's other posts, or a video's other shots, sit in the body; it
  // needs at least one.
  return Boolean(draft.body.trim())
}

/**
 * Skill: an approved idea, the account's settings and a format in; a finished
 * post in that format out. Every format of one idea in the same style shares
 * the first two instruction blocks, so the second and later formats read them
 * from cache.
 *
 * Pass `revise` for the single revision pass. Throws SkillError on failure or
 * an incomplete post; its usage is what that attempt cost.
 */
export async function writeVariant(
  input: {
    ctx: GenerationContext
    idea: Idea
    formatId: FormatId
    /** How this idea's posts on other platforms already open. */
    siblingOpenings?: string[]
    /** This idea's posts the reviewer approved on other platforms. */
    approvedSiblings?: ApprovedSibling[]
    /** What goes out with the text. */
    media?: MediaPlan
  },
  revise?: { previous: VariantDraft; failedChecks: string[] },
  /** A new version of an existing post, with what the reviewer wants changed. */
  regenerate?: RegenerateRequest
): Promise<{ draft: VariantDraft; usage: CallUsage; modelId: string }> {
  const { ctx, idea, formatId } = input
  const siblings = input.siblingOpenings ?? []
  const approved = input.approvedSiblings ?? []
  const { output, usage, modelId } = await runSkill({
    stage: 'drafting',
    // Formats in the same style share the first blocks and their cache
    // entries; cut before the goal, the author and readers are shared by
    // ideas with other goals too.
    instructions: [
      ...splitForCache(
        buildSharedInstructions(ctx, styleOfFormat(ctx, formatId)),
        GOAL_HEADING
      ),
      // Written from picked versions, the idea is their background only.
      buildIdeaBlock(idea, Boolean(regenerate?.versions?.length))
    ],
    cacheInstructions: true,
    prompt: revise
      ? buildRevisionPrompt(
          ctx,
          formatId,
          revise.previous,
          revise.failedChecks,
          siblings,
          approved,
          input.media,
          idea,
          // A draft written from picked versions is fixed with them in sight.
          fromVersionsOf(regenerate)
        )
      : regenerate
        ? buildRegeneratePrompt(
            ctx,
            formatId,
            regenerate.current,
            regenerate.instruction,
            siblings,
            approved,
            input.media,
            idea,
            regenerate.part,
            regenerate.versions
          )
        : buildFormatPrompt(ctx, formatId, siblings, approved, input.media, { idea }),
    // One schema for every format, so they share the prompt cache.
    schema: VariantOutputSchema,
    timeoutMs: DRAFTING_TIMEOUT_MS,
    maxRetries: 1,
    // Recorded apart from the first draft, so a post's cost shows each.
    recordAs: revise ? 'linting' : regenerate ? 'rewrite' : undefined
  })

  // Hashtags written into the text, a paragraph said twice or the ask
  // repeated at the end of the body are put right here, as for every format.
  const draft = tidyPostText(
    toVariantDraft(formatId, output),
    formatId,
    maxHashtagsOf(formatId, ctx.prefs.constraints.hashtags?.max ?? 3)
  )
  if (!isCompleteVariant(formatId, draft)) {
    throw new SkillError(
      `The model returned an incomplete ${FORMATS[formatId].label}.`,
      'failed',
      { usage }
    )
  }
  const cleaned =
    FORMATS[formatId].structure === 'single' ? withoutRepeatedHook(draft) : draft
  return { draft: cleaned, usage, modelId }
}
