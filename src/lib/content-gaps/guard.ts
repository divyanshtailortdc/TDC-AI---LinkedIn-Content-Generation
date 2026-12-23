import type {
  IdeaGapModelOutput,
  PostGapModelOutput
} from '@/lib/ai/skills/content-gaps/schema'
import { unsupportedFigures } from '@/lib/competitors/verify'
import { createHash } from 'node:crypto'
import { fieldText, occurrences, type GapPostText } from './apply'
import {
  NO_GAPS_MESSAGE,
  type GapEdit,
  type IdeaGapResult,
  type PostGap,
  type PostGapResult
} from './types'

/**
 * Turns the model's gap analysis into what is stored and shown, enforcing
 * the rules in code rather than trusting the model:
 * - a post with no critical gap and a "no significant gaps" verdict shows
 *   exactly that, with no padding suggestions;
 * - an edit is kept only when its passage appears exactly once in the field
 *   it names, it changes something, it holds no placeholder, and it adds no
 *   figure the post or the identity's details do not already contain;
 *   otherwise the suggestion stays, marked for the author to write;
 * - critical gaps come first.
 * Pure, so tests cover it without a model.
 */

const MAX_GAPS = 8
const PLACEHOLDER_RE = /\[[^\]\n]{1,60}\]|\{\{|\bTODO\b|\bXX+\b|\bINSERT\b/i

export function hashPostText(
  post: GapPostText & { cta?: string | null }
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        post.hook ?? '',
        post.body ?? '',
        post.cta ?? '',
        post.firstComment ?? ''
      ])
    )
    .digest('hex')
}

export function hashIdeaText(idea: {
  title?: string | null
  thesis?: string | null
  angle?: string | null
  hookConcept?: string | null
  coreArgument?: string | null
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        idea.title,
        idea.thesis,
        idea.angle,
        idea.hookConcept,
        idea.coreArgument
      ])
    )
    .digest('hex')
}

const clampScore = (n: number) =>
  Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 0)))

/** Why an edit cannot be applied as it is; null when it can. */
export function editProblem(
  edit: GapEdit,
  post: GapPostText,
  allowedCorpus: string
):
  | 'no_target'
  | 'ambiguous'
  | 'no_change'
  | 'placeholder'
  | 'new_figure'
  | null {
  const target = edit.target
  const text = edit.text
  if (!target.trim() || !text.trim()) return 'no_target'
  const n = occurrences(fieldText(post, edit.field), target)
  if (n === 0) return 'no_target'
  if (n > 1) return 'ambiguous'
  if (edit.op === 'replace' && text.trim() === target.trim()) return 'no_change'
  if (PLACEHOLDER_RE.test(text)) return 'placeholder'
  if (unsupportedFigures(text, allowedCorpus).length > 0) return 'new_figure'
  return null
}

export function finalizePostGaps(
  output: PostGapModelOutput,
  post: GapPostText,
  options: { allowedCorpus: string; competitorIntelUsed: boolean }
): PostGapResult {
  const corpus = `${post.hook}\n${post.body}\n${post.firstComment}\n${options.allowedCorpus}`
  const gaps: PostGap[] = []
  for (const raw of output.gaps ?? []) {
    if (!raw.title?.trim() || !raw.suggestion?.trim()) continue
    let needsAuthorInput = Boolean(raw.needsAuthorInput)
    let edit: GapEdit | null = null
    if (!needsAuthorInput && raw.edit && raw.edit.op !== 'none') {
      const candidate: GapEdit = {
        op: raw.edit.op,
        field: raw.edit.field,
        target: raw.edit.target,
        text: raw.edit.text
      }
      const problem = editProblem(candidate, post, corpus)
      if (problem === null) edit = candidate
      // Only the author can supply a placeholder's content or a new figure.
      else if (problem === 'placeholder' || problem === 'new_figure')
        needsAuthorInput = true
    }
    gaps.push({
      id: '',
      category: raw.category,
      severity: raw.severity,
      title: raw.title.trim(),
      explanation: raw.explanation.trim(),
      evidence: raw.evidence.trim(),
      suggestion: raw.suggestion.trim(),
      edit,
      needsAuthorInput
    })
  }

  const hasCritical = gaps.some(g => g.severity === 'critical')
  const noGaps =
    gaps.length === 0 ||
    (output.verdict === 'no_significant_gaps' && !hasCritical)
  if (noGaps) {
    return {
      status: 'no_significant_gaps',
      score: clampScore(output.score),
      summary: output.summary?.trim() || NO_GAPS_MESSAGE,
      gaps: [],
      competitorDifferentiation: [],
      recommendation: NO_GAPS_MESSAGE
    }
  }

  const ordered = [
    ...gaps.filter(g => g.severity === 'critical'),
    ...gaps.filter(g => g.severity === 'optional')
  ]
    .slice(0, MAX_GAPS)
    .map((g, i) => ({ ...g, id: `g${i + 1}` }))
  return {
    status: 'gaps_found',
    score: clampScore(output.score),
    summary: output.summary.trim(),
    gaps: ordered,
    competitorDifferentiation: options.competitorIntelUsed
      ? (output.competitorDifferentiation ?? [])
          .map(s => s.trim())
          .filter(Boolean)
          .slice(0, 3)
      : [],
    recommendation: output.recommendation.trim()
  }
}

/** Similarity at or above which an earlier idea or post counts as covering the same ground. */
export const COVERED_SIMILARITY = 0.82

export function finalizeIdeaGaps(
  output: IdeaGapModelOutput,
  options: {
    closestEarlier: { title: string; similarity: number } | null
    competitorIntelUsed: boolean
  }
): IdeaGapResult {
  const coveredBefore = Boolean(
    options.closestEarlier &&
    options.closestEarlier.similarity >= COVERED_SIMILARITY
  )
  const weaknesses = (output.weaknesses ?? [])
    .filter(w => w.title?.trim())
    .map(w => ({ title: w.title.trim(), explanation: w.explanation.trim() }))
  // The measured repeat is stated as a weakness even if the model missed it.
  if (
    coveredBefore &&
    !weaknesses.some(w =>
      /cover|repeat|already|similar/i.test(`${w.title} ${w.explanation}`)
    )
  ) {
    weaknesses.unshift({
      title: 'Already covered',
      explanation: `It is close in meaning to earlier work: “${options.closestEarlier!.title}”. Give it an angle that one did not take, or pick another idea.`
    })
  }
  return {
    score: clampScore(output.score),
    closestEarlier: options.closestEarlier,
    coveredBefore,
    weaknesses: weaknesses.slice(0, 6),
    missingPerspectives: (output.missingPerspectives ?? [])
      .map(s => s.trim())
      .filter(Boolean),
    competitorOpportunities: options.competitorIntelUsed
      ? (output.competitorOpportunities ?? [])
          .map(s => s.trim())
          .filter(Boolean)
      : [],
    improvements: (output.improvements ?? [])
      .filter(i => i.suggestion?.trim())
      .map(i => ({ suggestion: i.suggestion.trim(), why: i.why.trim() })),
    betterOpportunity: output.betterOpportunity?.trim() || null,
    // A measured repeat is never "ready to write" as it stands.
    recommendation:
      coveredBefore && output.recommendation === 'proceed'
        ? 'strengthen'
        : output.recommendation,
    recommendationReason: output.recommendationReason.trim()
  }
}
