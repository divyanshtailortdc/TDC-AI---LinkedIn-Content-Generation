import 'server-only'

import type { z } from 'zod'

import { runSkill } from '@/lib/ai/run-skill'
import {
  buildPrompt,
  INSTRUCTIONS,
  type BuildCompetitorPromptInput,
  type CompetitorBriefPart
} from './prompt'
import {
  CompetitorLandscapeSchema,
  CompetitorProfilesSchema,
  type CompetitorBriefOutput
} from './schema'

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
  // Two calls at once (one schema is over the grammar size limit, see
  // schema.ts). Either failing fails the brief, and stops the other.
  const sibling = new AbortController()
  const abortSignal = input.abortSignal
    ? AbortSignal.any([input.abortSignal, sibling.signal])
    : sibling.signal
  const run = <S extends z.ZodType>(part: CompetitorBriefPart, schema: S) =>
    runSkill({
      stage: 'research',
      instructions: INSTRUCTIONS,
      prompt: buildPrompt(input, part),
      schema,
      timeoutMs: SYNTHESIS_TIMEOUT_MS,
      maxRetries: 1,
      abortSignal,
      recordAs: 'competitor_research'
    }).catch((error: unknown) => {
      sibling.abort()
      throw error
    })

  const [profiles, landscape] = await Promise.all([
    run('profiles', CompetitorProfilesSchema),
    run('landscape', CompetitorLandscapeSchema)
  ])
  return {
    output: { ...landscape.output, competitors: profiles.output.competitors },
    modelUsed: `${landscape.providerName} (${landscape.modelId})`
  }
}
