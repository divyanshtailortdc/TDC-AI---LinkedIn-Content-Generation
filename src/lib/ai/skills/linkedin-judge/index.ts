import 'server-only'

import type { GenerationContext } from '@/lib/ai/context'
import { runSkill } from '@/lib/ai/run-skill'
import {
  runLinkedInHumanizerLint,
  type HumanizerOptions,
  type HumanizerResult
} from '@/lib/linkedin-lint/humanizer'
import { buildPrompt, INSTRUCTIONS } from './prompt'
import { LinkedInJudgeModelSchema } from './schema'
import {
  evaluateJudgeVerdict,
  isLinkedInJudgeEnabled,
  MAX_LINKEDIN_JUDGE_REVISIONS,
  type LinkedInJudgeVerdict
} from './severity'

export {
  evaluateJudgeVerdict,
  isLinkedInJudgeEnabled,
  MAX_LINKEDIN_JUDGE_REVISIONS,
  type LinkedInJudgeVerdict
}

const JUDGE_TIMEOUT_MS = 60_000

/**
 * Evaluates a LinkedIn draft using deterministic humanizer checks + the
 * LinkedIn rubric judge skill. Severity & pass/fail are computed in code.
 */
export async function judgeLinkedInDraft(input: {
  ctx: GenerationContext
  draftText: string
  evidenceSummary: string
  humanizerOptions?: HumanizerOptions
  precomputedHumanizer?: HumanizerResult
}): Promise<{
  verdict: LinkedInJudgeVerdict
  humanizer: HumanizerResult
  modelUsed: string
}> {
  const humanizer =
    input.precomputedHumanizer ??
    runLinkedInHumanizerLint(input.draftText, input.humanizerOptions)

  const result = await runSkill({
    stage: 'goal_review',
    instructions: INSTRUCTIONS,
    prompt: buildPrompt({
      ctx: input.ctx,
      draftText: input.draftText,
      evidenceSummary: input.evidenceSummary,
      humanizer
    }),
    schema: LinkedInJudgeModelSchema,
    timeoutMs: JUDGE_TIMEOUT_MS,
    maxRetries: 1,
    recordAs: 'linting'
  })

  const verdict = evaluateJudgeVerdict(result.output, humanizer)
  return {
    verdict,
    humanizer,
    modelUsed: `${result.providerName} (${result.modelId})`
  }
}

/**
 * Runs the opt-in LinkedIn judge + revision loop (hard cap: 2 revisions).
 * If `linkedin_judge_enabled` is false (default), runs ONLY the deterministic
 * zero-cost humanizer linter and skips paid judge model calls!
 */
export async function evaluateAndRefineLinkedInDraft(input: {
  ctx: GenerationContext
  initialDraft: string
  evidenceSummary: string
  humanizerOptions?: HumanizerOptions
  revise: (draft: string, feedback: string[]) => Promise<string>
  forceJudge?: boolean
}): Promise<{
  finalDraft: string
  revisionsUsed: number
  judgeRan: boolean
  humanizer: HumanizerResult
  verdict: LinkedInJudgeVerdict | null
}> {
  let draft = input.initialDraft
  let humanizer = runLinkedInHumanizerLint(draft, input.humanizerOptions)
  const judgeEnabled = input.forceJudge || isLinkedInJudgeEnabled(input.ctx.prefs)

  if (!judgeEnabled) {
    return {
      finalDraft: draft,
      revisionsUsed: 0,
      judgeRan: false,
      humanizer,
      verdict: null
    }
  }

  let revisionsUsed = 0
  let { verdict } = await judgeLinkedInDraft({
    ctx: input.ctx,
    draftText: draft,
    evidenceSummary: input.evidenceSummary,
    precomputedHumanizer: humanizer
  })

  while (!verdict.passesTarget && revisionsUsed < MAX_LINKEDIN_JUDGE_REVISIONS) {
    const feedback = [
      ...verdict.severe.map(i => `[SEVERE] ${i.message}${i.suggestedFix ? ` Fix: ${i.suggestedFix}` : ''}`),
      ...verdict.mild.slice(0, 6).map(i => `[MILD] ${i.message}${i.suggestedFix ? ` Fix: ${i.suggestedFix}` : ''}`)
    ]
    draft = await input.revise(draft, feedback)
    revisionsUsed++
    humanizer = runLinkedInHumanizerLint(draft, input.humanizerOptions)
    const next = await judgeLinkedInDraft({
      ctx: input.ctx,
      draftText: draft,
      evidenceSummary: input.evidenceSummary,
      precomputedHumanizer: humanizer
    })
    verdict = next.verdict
  }

  return {
    finalDraft: draft,
    revisionsUsed,
    judgeRan: true,
    humanizer,
    verdict
  }
}
