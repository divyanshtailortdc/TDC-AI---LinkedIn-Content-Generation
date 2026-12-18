import 'server-only'

import type { Idea } from '@/db/schema'
import { DEFAULT_FORMAT, type MediaFormat } from '@/lib/formats/types'
import { maxHashtagsOf, tidyPostText } from '@/lib/post-tidy'
import type { GenerationContext } from '../../context'
import { runSkill, SkillError } from '../../run-skill'
import type { CallUsage } from '../../usage'
import { splitForCache } from '../../cache-breakpoints'
import { fromVersionsOf, type PickedVersion } from '../shared/picked-versions'
import type { RegeneratePart } from '../shared/regenerate-part'
import { isCompleteDraft, withoutRepeatedHook } from './guard'
import {
  buildInstructions,
  GOAL_HEADING,
  buildPrompt,
  buildRegeneratePrompt,
  buildRevisionPrompt
} from './prompt'
import { DraftGenerationSchema, type DraftGenerationResult } from './schema'

export type { DraftGenerationResult } from './schema'

/** What a regenerate starts from: the post as it stands, and what to change. */
export interface RegenerateRequest {
  current: {
    hook: string
    body: string
    cta?: string | null
    /** A video's shots and caption, so its new version is written from them. */
    payload?: Record<string, unknown> | null
  }
  /** The reviewer's words; null for "just another take". */
  instruction: string | null
  /** Only this part is kept from what is written; absent for the whole post. */
  part?: RegeneratePart
  /**
   * Generate from versions: the versions picked to write the new one from,
   * shown in place of the current version. Always the whole post.
   */
  versions?: PickedVersion[]
}

/**
 * A bound on one drafting call, retries included, so a call that never
 * answers fails that idea instead of holding a drafting slot. Many times
 * what a draft takes (about 10s).
 */
const DRAFTING_TIMEOUT_MS = 120_000

/**
 * Skill: an approved idea plus the account's settings in; a finished post
 * (hook, body, CTA, first comment, hashtags, alternate hooks, self-scores) out.
 *
 * Pass `revise` for the single revision pass: the previous draft and the
 * linter messages it failed. Throws SkillError on failure or an incomplete
 * draft; its usage is what that attempt cost.
 */
export async function writeDraft(
  input: {
    ctx: GenerationContext
    idea: Idea
    /** What goes out with the text; a carousel's caption is written as one. */
    mediaFormat?: MediaFormat | null
    /**
     * The media will not change after drafting (a rewrite, or media the user
     * chose), so a post without slides must not mention them.
     */
    mediaFixed?: boolean
  },
  revise?: { previous: DraftGenerationResult; failedChecks: string[] },
  /** A new version of an existing post, with what the reviewer wants changed. */
  regenerate?: RegenerateRequest
): Promise<{
  draft: DraftGenerationResult
  usage: CallUsage
  modelId: string
}> {
  const { output, usage, modelId } = await runSkill({
    stage: 'drafting',
    // Cut before the goal: the author, offerings and readers are the same
    // for every draft on this platform, so drafts of ideas with other goals
    // still read them from cache; the rest is shared by ideas with this goal.
    instructions: splitForCache(buildInstructions(input.ctx), GOAL_HEADING),
    cacheInstructions: true,
    prompt: revise
      ? buildRevisionPrompt(
          input.ctx,
          input.idea,
          revise.previous,
          revise.failedChecks,
          input.mediaFormat,
          input.mediaFixed,
          // A draft written from picked versions is fixed with them in sight.
          fromVersionsOf(regenerate)
        )
      : regenerate
        ? buildRegeneratePrompt(
            input.ctx,
            input.idea,
            regenerate.current,
            regenerate.instruction,
            input.mediaFormat,
            input.mediaFixed,
            regenerate.part,
            regenerate.versions
          )
        : buildPrompt(input.ctx, input.idea, input.mediaFormat, input.mediaFixed),
    schema: DraftGenerationSchema,
    timeoutMs: DRAFTING_TIMEOUT_MS,
    maxRetries: 1,
    // Recorded apart from the first draft, so a post's cost shows each.
    recordAs: revise ? 'linting' : regenerate ? 'rewrite' : undefined
  })

  if (!isCompleteDraft(output)) {
    throw new SkillError('The model returned an incomplete draft.', 'failed', {
      usage
    })
  }
  // Hashtags written into the text, a paragraph said twice or the ask
  // repeated at the end of the body are put right here, as for every format.
  const draft = tidyPostText(
    output,
    DEFAULT_FORMAT,
    maxHashtagsOf(DEFAULT_FORMAT, input.ctx.prefs.constraints.hashtags?.max ?? 3)
  )
  return { draft: withoutRepeatedHook(draft), usage, modelId }
}
