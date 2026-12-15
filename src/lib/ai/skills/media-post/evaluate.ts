import 'server-only'

import type { PlatformId } from '@/lib/platforms'
import { z } from 'zod'
import type { MediaPostDraft } from '~/lib/media-upload/drafts'
import {
  renderAudienceBlock,
  renderGoalBlock,
  renderIdentityBlock,
  renderVoiceBlock,
  type GenerationContext
} from '../../context'
import { runSkill, SkillError } from '../../run-skill'
import { EMPTY_USAGE, type CallUsage } from '../../usage'
import { renderAnalysis, styleOf } from './prompt'
import type { MediaAnalysis } from './schema'

/**
 * Semantic quality evaluation stage for posts generated from video/media.
 * Runs in one batched text-only call (no frames re-sent) at `media_post_review`
 * and catches weaknesses deterministic regexes cannot see: generic hooks,
 * transcript-summary feel, weak audience fit, off-brand tone, or bland CTAs.
 */

export const MIN_DIMENSION_SCORE = 68
export const MIN_OVERALL_SCORE = 75

export const QualityScoresSchema = z.object({
  videoRelevance: z.number().min(0).max(100),
  hookStrength: z.number().min(0).max(100),
  audienceRelevance: z.number().min(0).max(100),
  writingQuality: z.number().min(0).max(100),
  brandVoiceConsistency: z.number().min(0).max(100),
  clarityAndEngagement: z.number().min(0).max(100),
  ctaRelevance: z.number().min(0).max(100)
})

export const PostQualityEvaluationSchema = z.object({
  platform: z.string(),
  overallScore: z.number().min(0).max(100),
  scores: QualityScoresSchema,
  verdict: z.enum(['pass', 'revise']),
  issues: z
    .array(z.string())
    .describe(
      'Concrete, actionable problems to fix when verdict is "revise". Empty when "pass".'
    ),
  revisionGuidance: z
    .string()
    .describe(
      'Short, specific editorial direction for rewriting weak sections while preserving accuracy.'
    )
})

export const MediaQualityEvaluationSchema = z.object({
  evaluations: z.array(PostQualityEvaluationSchema)
})

export type PostQualityEvaluation = z.infer<typeof PostQualityEvaluationSchema>
export type QualityScores = z.infer<typeof QualityScoresSchema>

export const EVALUATION_INSTRUCTIONS = `You are a demanding editorial director reviewing AI-generated social media posts before they go to a client.
Your job is to evaluate each post against the analyzed video insights, the author's brand/voice/audience context, and the platform's norms.

Score each dimension strictly from 0 to 100:
1. videoRelevance: Is the post genuinely grounded in what the video shows, says and means, without inventing facts, features or statistics?
2. hookStrength: Is the opening line original, specific and scroll-stopping — never a generic cliché, transcript opener or "In this video..."?
3. audienceRelevance: Does it speak directly to the target audience's pain points, reality and level of sophistication?
4. writingQuality: Does it read like polished, natural, human ChatGPT-grade strategist prose (varied rhythm, concrete wording, no filler, not a transcript summary)?
5. brandVoiceConsistency: Does it match the author's identity, tone, formality, directness, perspective and guardrails?
6. clarityAndEngagement: Is the structure clear, scannable and tailored to that specific platform (LinkedIn vs Instagram vs Facebook etc.)?
7. ctaRelevance: Does the closing CTA or question fit naturally and invite real engagement or action?

Set verdict to "revise" if overallScore < ${MIN_OVERALL_SCORE} or any dimension scores below ${MIN_DIMENSION_SCORE}, and give concrete, specific editorial fixes (never vague praise or generic advice). Set verdict to "pass" when publication-ready.`

export function buildEvaluationPrompt(input: {
  ctx: GenerationContext
  kind: 'image' | 'video'
  analysis: MediaAnalysis
  notes: string
  drafts: readonly MediaPostDraft[]
}): string {
  const style = styleOf(input.analysis)
  return [
    'BRAND & VOICE CONTEXT',
    renderIdentityBlock(input.ctx),
    '',
    'AUDIENCE',
    renderAudienceBlock(input.ctx),
    '',
    'VOICE',
    renderVoiceBlock(input.ctx),
    '',
    input.ctx.goalChosen && input.ctx.primaryGoal
      ? 'GOAL (the author picked it for these posts: each serves it and ends on one of its calls to action)'
      : 'GOAL',
    input.ctx.goalChosen && !input.ctx.primaryGoal
      ? 'The author picked no goal for these posts.'
      : renderGoalBlock(input.ctx.primaryGoal),
    '',
    `ANALYZED ${input.kind.toUpperCase()} INSIGHTS (style: ${style})`,
    renderAnalysis(input.analysis),
    input.notes.trim() ? `\nAUTHOR NOTES:\n${input.notes.trim()}` : '',
    '',
    'GENERATED POSTS TO EVALUATE',
    input.drafts
      .map(d =>
        JSON.stringify({
          platform: d.platform,
          formatId: d.formatId,
          title: d.title || undefined,
          hook: d.hook,
          body: d.body,
          cta: d.cta,
          hashtags: d.hashtags
        })
      )
      .join('\n\n')
  ]
    .filter(Boolean)
    .join('\n')
}

const DIMENSION_LABELS: Record<keyof QualityScores, string> = {
  videoRelevance: 'Video relevance & factual accuracy',
  hookStrength: 'Hook strength & originality',
  audienceRelevance: 'Audience relevance',
  writingQuality: 'Professional writing quality',
  brandVoiceConsistency: 'Brand voice consistency',
  clarityAndEngagement: 'Clarity & engagement',
  ctaRelevance: 'CTA relevance'
}

/** Converts a failing semantic evaluation into concrete rewrite instructions. */
export function evaluationProblemsFor(
  evaluation: PostQualityEvaluation | undefined
): string[] {
  if (!evaluation) return []
  const weakDims = (
    Object.entries(evaluation.scores) as Array<[keyof QualityScores, number]>
  )
    .filter(([, score]) => score < MIN_DIMENSION_SCORE)
    .map(([key, score]) => `${DIMENSION_LABELS[key]} (${score}/100)`)

  const needsRevision =
    evaluation.verdict === 'revise' ||
    evaluation.overallScore < MIN_OVERALL_SCORE ||
    weakDims.length > 0

  if (!needsRevision) return []

  const problems = evaluation.issues
    .map(issue => issue.trim())
    .filter(Boolean)
  if (weakDims.length > 0) {
    problems.push(`Strengthen weak areas: ${weakDims.join(', ')}.`)
  }
  if (evaluation.revisionGuidance.trim()) {
    problems.push(evaluation.revisionGuidance.trim())
  }
  return Array.from(new Set(problems))
}

/** Finds the evaluation matching a platform (case-insensitive). */
export function evaluationFor(
  evaluations: readonly PostQualityEvaluation[],
  platform: PlatformId
): PostQualityEvaluation | undefined {
  return evaluations.find(
    e => e.platform.trim().toLowerCase() === platform.toLowerCase()
  )
}

/**
 * Runs the semantic quality evaluation stage on generated drafts.
 * Fails open on timeout/provider error so deterministic checks still guard output.
 */
export async function evaluateMediaPosts(input: {
  ctx: GenerationContext
  kind: 'image' | 'video'
  analysis: MediaAnalysis
  notes: string
  drafts: readonly MediaPostDraft[]
  timeoutMs: number
  abortSignal?: AbortSignal
}): Promise<{ evaluations: PostQualityEvaluation[]; usage: CallUsage }> {
  if (input.drafts.length === 0) {
    return { evaluations: [], usage: EMPTY_USAGE }
  }
  try {
    const res = await runSkill({
      stage: 'media_post_review',
      instructions: EVALUATION_INSTRUCTIONS,
      prompt: buildEvaluationPrompt({
        ctx: input.ctx,
        kind: input.kind,
        analysis: input.analysis,
        notes: input.notes,
        drafts: input.drafts
      }),
      schema: MediaQualityEvaluationSchema,
      timeoutMs: input.timeoutMs,
      maxRetries: 0,
      abortSignal: input.abortSignal
    })
    return { evaluations: res.output.evaluations, usage: res.usage }
  } catch (err) {
    if (input.abortSignal?.aborted) throw err
    const usage = err instanceof SkillError ? err.usage : EMPTY_USAGE
    console.warn(
      'Semantic media post evaluation failed; falling back to deterministic checks:',
      err
    )
    return { evaluations: [], usage }
  }
}
