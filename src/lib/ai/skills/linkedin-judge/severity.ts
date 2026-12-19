import type { HumanizerResult } from '@/lib/linkedin-lint/humanizer'
import type { LinkedInJudgeModelOutput, JudgeCriterion } from './schema'

/**
 * Deterministic severity assignment for the LinkedIn quality judge (Phase 4).
 * The model never decides severity or pass/fail — TypeScript code does.
 *
 * Rules:
 * - Any criterion score <= 2 => severe issue.
 * - Evidence accuracy score <= 3 => severe issue (never tolerate weak factual grounding).
 * - Other criterion scores === 3 => mild issue.
 * - Plus all deterministic humanizer lint findings.
 *
 * Target: 0 severe issues AND <= 5 mild issues.
 */

export const MAX_LINKEDIN_JUDGE_REVISIONS = 2
export const MAX_MILD_ISSUES_TARGET = 5

export interface EvaluatedJudgeIssue {
  source: 'judge' | 'humanizer'
  criterion: JudgeCriterion | string
  severity: 'severe' | 'mild'
  message: string
  suggestedFix?: string
}

export interface LinkedInJudgeVerdict {
  severe: EvaluatedJudgeIssue[]
  mild: EvaluatedJudgeIssue[]
  passesTarget: boolean
  avgScore: number
  needsHumanReview: string[]
  overallSummary: string
}

const ALWAYS_SEVERE_AT_THREE = new Set<JudgeCriterion>(['evidence_accuracy'])

export function evaluateJudgeVerdict(
  judgeOutput: LinkedInJudgeModelOutput,
  humanizer: HumanizerResult
): LinkedInJudgeVerdict {
  const severe: EvaluatedJudgeIssue[] = []
  const mild: EvaluatedJudgeIssue[] = []

  // Deterministic humanizer findings first
  for (const h of humanizer.all) {
    const entry: EvaluatedJudgeIssue = {
      source: 'humanizer',
      criterion: h.code,
      severity: h.severity,
      message: h.message
    }
    if (h.severity === 'severe') severe.push(entry)
    else mild.push(entry)
  }

  // Deterministic severity mapping for judge rubric scores
  let scoreSum = 0
  for (const c of judgeOutput.criteria) {
    scoreSum += c.score
    if (c.score <= 2 || (c.score === 3 && ALWAYS_SEVERE_AT_THREE.has(c.criterion))) {
      severe.push({
        source: 'judge',
        criterion: c.criterion,
        severity: 'severe',
        message: `${c.criterion} scored ${c.score}/5: ${c.note}`,
        ...(c.suggestedFix ? { suggestedFix: c.suggestedFix } : {})
      })
    } else if (c.score === 3) {
      mild.push({
        source: 'judge',
        criterion: c.criterion,
        severity: 'mild',
        message: `${c.criterion} scored ${c.score}/5: ${c.note}`,
        ...(c.suggestedFix ? { suggestedFix: c.suggestedFix } : {})
      })
    }
  }

  const needsHumanReview = [...humanizer.needsHumanReview]
  if (judgeOutput.needsHumanPerspective && judgeOutput.humanReviewReason?.trim()) {
    needsHumanReview.push(judgeOutput.humanReviewReason.trim())
  }

  const avgScore =
    judgeOutput.criteria.length > 0
      ? Number((scoreSum / judgeOutput.criteria.length).toFixed(2))
      : 0

  return {
    severe,
    mild,
    passesTarget: severe.length === 0 && mild.length <= MAX_MILD_ISSUES_TARGET,
    avgScore,
    needsHumanReview: Array.from(new Set(needsHumanReview)),
    overallSummary: judgeOutput.overallSummary
  }
}

/** True only when the user explicitly opted into the LinkedIn judge via preferences. */
export function isLinkedInJudgeEnabled(
  prefs: { constraints?: { linkedin_judge_enabled?: boolean } } | null | undefined
): boolean {
  return prefs?.constraints?.linkedin_judge_enabled === true
}
