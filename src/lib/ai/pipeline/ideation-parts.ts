import type { StyleMix } from '@/lib/formats'
import type { GenerationContext } from '../context'
import { staggerAfterFirst, type Stagger } from '../cache-breakpoints'
import { SkillError } from '../run-skill'
import { addUsage, EMPTY_USAGE, type CallUsage } from '../usage'
import {
  generateIdeas,
  planIdeationGroups,
  type GeneratedIdeaItem,
  type GroundingCorpus,
  type IdeationChannels
} from '../skills/ideation'

/**
 * How long the first part of a run written in parts gets before the rest
 * start, so they read its prompt from the cache instead of each writing it
 * (staggerAfterFirst): enough for the provider to have read a prompt of
 * about 15,000 tokens.
 */
export const CACHE_HEAD_START_MS = 3000

type Missed = { title: string; reason: string; goalId?: string }

/**
 * A run's candidate ideas written and judged against their goals. With
 * `maxParts` above 1 and enough candidates, they are written in parts at
 * once (../skills/ideation/groups), and each part's ideas go to the review
 * as soon as that part is written, while the others are still writing. With
 * one part, this is the single call and the review after it, as always.
 *
 * `review` judges a batch and accounts for its own spend; `shared` is set
 * for the review of a part, so the prompt every part's review shares is
 * cached. Ideation's spend is returned. A part that fails costs only its own
 * ideas; `modelError` is set only when every part failed.
 */
export async function writeAndReviewIdeas(input: {
  ctx: GenerationContext
  corpus: GroundingCorpus
  history: string
  candidateCount: number
  assignedGoals: string[]
  channels: IdeationChannels | null
  style: StyleMix
  maxParts: number
  /** Varies which part gets which lens (seedFrom of the run id). */
  seed: number
  abortSignal?: AbortSignal
  review: (
    ideas: GeneratedIdeaItem[],
    shared: { stagger?: Stagger } | null
  ) => Promise<{ kept: GeneratedIdeaItem[]; missed: Missed[] }>
}): Promise<{
  /** Every idea the model wrote, in part order. */
  candidates: GeneratedIdeaItem[]
  /** Dropped by the grounding check, with why. */
  discarded: Missed[]
  /** Missed their goal in the review, with why. */
  missed: Missed[]
  /** Grounded and not missing their goal, scored. */
  kept: GeneratedIdeaItem[]
  /** How many passed the grounding check. */
  grounded: number
  usage: CallUsage
  parts: number
  partErrors: string[]
  modelError: string | null
}> {
  const groups = planIdeationGroups({
    candidateCount: input.candidateCount,
    assignedGoals: input.assignedGoals,
    style: input.style,
    maxParts: input.maxParts,
    seed: input.seed
  })
  const inParts = groups.length > 1
  const ideateStagger = inParts ? staggerAfterFirst(CACHE_HEAD_START_MS) : undefined
  const reviewStagger = inParts ? staggerAfterFirst(CACHE_HEAD_START_MS) : undefined
  let usage: CallUsage = EMPTY_USAGE
  const partErrors: string[] = []

  const parts = await Promise.all(
    groups.map(async group => {
      let written: Awaited<ReturnType<typeof generateIdeas>> | null = null
      try {
        written = await generateIdeas({
          ctx: input.ctx,
          corpus: input.corpus,
          history: input.history,
          candidateCount: group.count,
          assignedGoals: group.assignedGoals,
          abortSignal: input.abortSignal,
          channels: input.channels,
          ...(inParts ? { group, stagger: ideateStagger } : {})
        })
        usage = addUsage(usage, written.usage)
      } catch (err: any) {
        partErrors.push(err?.message || 'Idea generation failed')
        // Tokens billed before a schema rejection still count.
        if (err instanceof SkillError) usage = addUsage(usage, err.usage)
        console.error(
          inParts
            ? `Idea generation failed for part ${group.index + 1}:`
            : 'Idea generation failed:',
          err
        )
      }
      const valid = written?.valid ?? []
      const judged = await input.review(
        valid,
        inParts ? { stagger: reviewStagger } : null
      )
      return { written, grounded: valid.length, ...judged }
    })
  )

  return {
    candidates: parts.flatMap(p => p.written?.candidates ?? []),
    discarded: parts.flatMap(p => p.written?.discarded ?? []),
    missed: parts.flatMap(p => p.missed),
    kept: parts.flatMap(p => p.kept),
    grounded: parts.reduce((sum, p) => sum + p.grounded, 0),
    usage,
    parts: groups.length,
    partErrors,
    modelError: partErrors.length === groups.length ? partErrors[0]! : null
  }
}
