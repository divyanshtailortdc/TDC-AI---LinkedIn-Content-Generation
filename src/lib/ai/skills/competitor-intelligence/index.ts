import 'server-only'

import { runSkill } from '@/lib/ai/run-skill'
import {
  buildPrompt,
  INSTRUCTIONS,
  type BuildCompetitorPromptInput
} from './prompt'
import { CompetitorBriefSchema, type CompetitorBriefOutput } from './schema'

export type {
  BuildCompetitorPromptInput,
  CompetitorPromptCompetitor
} from './prompt'
export type { CompetitorBriefOutput } from './schema'

const SYNTHESIS_TIMEOUT_MS = 150_000

/**
 * Skill: turns the public sources gathered for an identity's competitors
 * into a structured brief. Verified in code afterwards
 * (src/lib/competitors/verify.ts): unknown source labels are dropped,
 * unsupported observations become assumptions, and figures no source shows
 * are removed.
 */
export async function synthesizeCompetitorBrief(
  input: BuildCompetitorPromptInput & { abortSignal?: AbortSignal }
): Promise<{ output: CompetitorBriefOutput; modelUsed: string }> {
  const result = await runSkill({
    stage: 'research',
    instructions: INSTRUCTIONS,
    prompt: buildPrompt(input),
    schema: CompetitorBriefSchema,
    timeoutMs: SYNTHESIS_TIMEOUT_MS,
    maxRetries: 1,
    abortSignal: input.abortSignal,
    recordAs: 'competitor_research'
  })
  return {
    output: result.output,
    modelUsed: `${result.providerName} (${result.modelId})`
  }
}
