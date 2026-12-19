import 'server-only'

import type { GenerationContext } from '@/lib/ai/context'
import { runSkill } from '@/lib/ai/run-skill'
import type { LinkedInIdeaItem } from '@/lib/ai/skills/linkedin-ideation/schema'
import {
  evaluateAndRefineLinkedInDraft,
  type LinkedInJudgeVerdict
} from '@/lib/ai/skills/linkedin-judge'
import type { HumanizerResult } from '@/lib/linkedin-lint/humanizer'
import { buildDraftPrompt, buildRevisionPrompt, INSTRUCTIONS } from './prompt'
import {
  LinkedInPostWriterModelSchema,
  type LinkedInPostWriterOutput
} from './schema'

export type { LinkedInPostWriterOutput } from './schema'

const DRAFT_TIMEOUT_MS = 120_000

/** Splits a flat revised post string back into hook / body / cta cleanly. */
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
 * Runs deterministic zero-cost humanizer checks on every draft, and runs the
 * LLM quality judge + up to 2 revisions ONLY when opted in via preferences
 * (`postConstraints.linkedin_judge_enabled === true`).
 */
export async function writeLinkedInHumanPost(input: {
  ctx: GenerationContext
  idea: LinkedInIdeaItem
  suppliedPersonalContext?: string | null
  recentFormulaIds?: string[]
  forceJudge?: boolean
}): Promise<{
  post: LinkedInPostWriterOutput
  finalText: string
  revisionsUsed: number
  judgeRan: boolean
  humanizer: HumanizerResult
  verdict: LinkedInJudgeVerdict | null
  modelUsed: string
}> {
  const evidenceSummary = input.idea.supportingEvidence
    .map(e => `[${e.classification}] ${e.claim}${e.sourceUrl ? ` (${e.sourceUrl})` : ''}`)
    .join('\n')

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

  let latestPost = initial.output
  const hasSuppliedPersonalStory = Boolean(input.suppliedPersonalContext?.trim())
  const suppliedFigures = collectSuppliedFigures(
    input.idea,
    input.suppliedPersonalContext
  )

  const refined = await evaluateAndRefineLinkedInDraft({
    ctx: input.ctx,
    initialDraft: joinDraft(latestPost),
    evidenceSummary,
    forceJudge: input.forceJudge,
    humanizerOptions: {
      hasSuppliedPersonalStory,
      suppliedFigures
    },
    revise: async (currentDraft, feedback) => {
      const next = await runSkill({
        stage: 'drafting',
        instructions: INSTRUCTIONS,
        prompt: buildRevisionPrompt({
          currentDraft,
          feedback,
          evidenceSummary
        }),
        schema: LinkedInPostWriterModelSchema,
        timeoutMs: DRAFT_TIMEOUT_MS,
        maxRetries: 1,
        recordAs: 'linting'
      })
      latestPost = next.output
      return joinDraft(latestPost)
    }
  })

  const mergedFlags = Array.from(
    new Set([
      ...latestPost.humanReviewFlags,
      ...refined.humanizer.needsHumanReview,
      ...(refined.verdict?.needsHumanReview ?? [])
    ])
  )

  return {
    post: {
      ...latestPost,
      needsHumanReview: latestPost.needsHumanReview || mergedFlags.length > 0,
      humanReviewFlags: mergedFlags
    },
    finalText: refined.finalDraft,
    revisionsUsed: refined.revisionsUsed,
    judgeRan: refined.judgeRan,
    humanizer: refined.humanizer,
    verdict: refined.verdict,
    modelUsed: `${initial.providerName} (${initial.modelId})`
  }
}
