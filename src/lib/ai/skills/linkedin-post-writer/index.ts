import 'server-only'

import type { GenerationContext } from '@/lib/ai/context'
import { runSkill } from '@/lib/ai/run-skill'
import type { LinkedInIdeaItem } from '@/lib/ai/skills/linkedin-ideation/schema'
import {
  runLinkedInHumanizerLint,
  type HumanizerResult
} from '@/lib/linkedin-lint/humanizer'
import { buildDraftPrompt, INSTRUCTIONS } from './prompt'
import {
  LinkedInPostWriterModelSchema,
  type LinkedInPostWriterOutput
} from './schema'

export type { LinkedInPostWriterOutput } from './schema'

const DRAFT_TIMEOUT_MS = 120_000

/** Joins hook / body / cta into one post string. */
function joinDraft(d: Pick<LinkedInPostWriterOutput, 'hook' | 'body' | 'cta'>): string {
  return [d.hook.trim(), d.body.trim(), d.cta.trim()].filter(Boolean).join('\n\n')
}

function collectSuppliedFigures(idea: LinkedInIdeaItem, extra?: string | null): string[] {
  const source = [
    extra ?? '',
    idea.storySpine.evidence,
    ...idea.supportingEvidence.map(e => e.claim)
  ].join(' ')
  return source.match(/\b\d+(?:\.\d+)?%|\$\d[\d,.]*/g) ?? []
}

/**
 * Dedicated Phase 4 human-like LinkedIn post writer.
 * Runs deterministic zero-cost humanizer checks on every draft.
 */
export async function writeLinkedInHumanPost(input: {
  ctx: GenerationContext
  idea: LinkedInIdeaItem
  suppliedPersonalContext?: string | null
  recentFormulaIds?: string[]
}): Promise<{
  post: LinkedInPostWriterOutput
  finalText: string
  humanizer: HumanizerResult
  modelUsed: string
}> {
  const initial = await runSkill({
    stage: 'drafting',
    instructions: INSTRUCTIONS,
    prompt: buildDraftPrompt({
      ctx: input.ctx,
      idea: input.idea,
      suppliedPersonalContext: input.suppliedPersonalContext,
      recentFormulaIds: input.recentFormulaIds
    }),
    schema: LinkedInPostWriterModelSchema,
    timeoutMs: DRAFT_TIMEOUT_MS,
    maxRetries: 1
  })

  const latestPost = initial.output
  const hasSuppliedPersonalStory = Boolean(input.suppliedPersonalContext?.trim())
  const suppliedFigures = collectSuppliedFigures(
    input.idea,
    input.suppliedPersonalContext
  )

  const finalText = joinDraft(latestPost)
  const humanizer = runLinkedInHumanizerLint(finalText, {
    hasSuppliedPersonalStory,
    suppliedFigures
  })

  const mergedFlags = Array.from(
    new Set([
      ...latestPost.humanReviewFlags,
      ...humanizer.needsHumanReview
    ])
  )

  return {
    post: {
      ...latestPost,
      needsHumanReview: latestPost.needsHumanReview || mergedFlags.length > 0,
      humanReviewFlags: mergedFlags
    },
    finalText,
    humanizer,
    modelUsed: `${initial.providerName} (${initial.modelId})`
  }
}
