import { classifyLinkedInHook, measureHookDiversity } from '@/lib/linkedin-hooks/formulas'
import {
  engagementRate,
  hasAnyEngagementMetric,
  nullableAverage,
  nullableSum,
  totalEngagement
} from './metrics'
import type {
  FormatInsight,
  HookPatternInsight,
  LinkedInAnalyticsDraftInput,
  LinkedInAnalyticsInput,
  LinkedInAnalyticsReport,
  TopicInsight
} from './types'

/**
 * Pure deterministic LinkedIn analytics engine (Phase 2).
 *
 * Explicitly separates:
 * - `performance_analysis`: at least one published post has real metrics
 *   (distinguishing manual vs automatic sources).
 * - `content_pattern_analysis`: no engagement metrics exist yet, so findings
 *   reflect review behavior (approved/rejected/edited) and writing patterns —
 *   NEVER fabricated performance claims.
 */

const APPROVED_STATUSES = new Set(['approved', 'scheduled', 'published'])

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

function topicKey(draft: LinkedInAnalyticsDraftInput): string {
  const explicit = draft.topic?.trim()
  if (explicit) return explicit.toLowerCase().replace(/\s+/g, ' ').slice(0, 60)
  const words = draft.hook
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter(w => w.length > 3)
    .slice(0, 4)
  return words.length > 0 ? words.join(' ') : 'uncategorized'
}

function lengthBucket(words: number): string {
  if (words < 80) return 'short (<80 words)'
  if (words < 180) return 'medium (80-179 words)'
  if (words < 300) return 'long (180-299 words)'
  return 'deep (300+ words)'
}

export function analyzeLinkedInContent(
  input: LinkedInAnalyticsInput
): LinkedInAnalyticsReport {
  const analyzedAt = input.analyzedAt ?? new Date().toISOString()
  const drafts = input.drafts
  const published = drafts.filter(d => d.isPublished || d.status === 'published')

  const draftsWithMetrics = drafts.filter(d => hasAnyEngagementMetric(d.metrics))
  const withManualMetrics = draftsWithMetrics.filter(
    d => d.metrics?.source === 'manual'
  ).length
  const withAutomaticMetrics = draftsWithMetrics.filter(
    d => d.metrics?.source === 'automatic'
  ).length

  const hasPerformanceData = draftsWithMetrics.length > 0
  const analysisMode = hasPerformanceData
    ? 'performance_analysis'
    : 'content_pattern_analysis'
  const analysisLabel = hasPerformanceData
    ? 'Performance Analysis (Backed by Recorded Metrics)'
    : 'Content-Pattern & Review-Behavior Analysis'
  const analysisCaveat = hasPerformanceData
    ? `Based on ${draftsWithMetrics.length} post(s) with recorded metrics (${withManualMetrics} manual, ${withAutomaticMetrics} automatic). Missing metrics are excluded, never estimated.`
    : 'No engagement metrics have been entered yet. Insights reflect review behavior (approvals, rejections, edits) and writing patterns — not live LinkedIn reach or engagement.'

  // Engagement aggregate (only real values; null when absent)
  const totalImpressions = nullableSum(draftsWithMetrics.map(d => d.metrics?.impressions))
  const totalReactions = nullableSum(draftsWithMetrics.map(d => d.metrics?.reactions))
  const totalComments = nullableSum(draftsWithMetrics.map(d => d.metrics?.comments))
  const totalShares = nullableSum(draftsWithMetrics.map(d => d.metrics?.shares))
  const avgEngagementRate = nullableAverage(
    draftsWithMetrics.map(d => engagementRate(d.metrics))
  )
  const commentToReactionRatio =
    totalReactions !== null && totalReactions > 0 && totalComments !== null
      ? Number((totalComments / totalReactions).toFixed(3))
      : null

  // Review behavior
  const approvedCount = drafts.filter(d => APPROVED_STATUSES.has(d.status)).length
  const rejectedCount = drafts.filter(d => d.status === 'rejected').length
  const editedCount = drafts.filter(d => d.wasEdited).length
  const reviewedTotal = approvedCount + rejectedCount

  // Group by topic
  const topicBuckets = new Map<string, LinkedInAnalyticsDraftInput[]>()
  for (const d of drafts) {
    const key = topicKey(d)
    const list = topicBuckets.get(key) ?? []
    list.push(d)
    topicBuckets.set(key, list)
  }

  const topicInsights: TopicInsight[] = Array.from(topicBuckets.entries()).map(
    ([topic, items]) => {
      const metricItems = items.filter(i => hasAnyEngagementMetric(i.metrics))
      return {
        topic,
        postCount: items.length,
        approvedCount: items.filter(i => APPROVED_STATUSES.has(i.status)).length,
        rejectedCount: items.filter(i => i.status === 'rejected').length,
        editedCount: items.filter(i => i.wasEdited).length,
        publishedWithMetrics: metricItems.length,
        avgEngagementRate: nullableAverage(
          metricItems.map(i => engagementRate(i.metrics))
        ),
        avgTotalEngagement: nullableAverage(
          metricItems.map(i => totalEngagement(i.metrics)),
          1
        )
      }
    }
  )

  const rankScore = (t: TopicInsight) => {
    if (hasPerformanceData && t.avgEngagementRate !== null) {
      return t.avgEngagementRate * 100
    }
    const decided = t.approvedCount + t.rejectedCount
    return decided > 0 ? t.approvedCount / decided : 0.5
  }

  const sortedTopics = topicInsights.slice().sort((a, b) => rankScore(b) - rankScore(a))
  const strongTopics = sortedTopics
    .filter(t => (hasPerformanceData ? t.avgEngagementRate !== null : t.approvedCount > t.rejectedCount))
    .slice(0, 5)
  const weakTopics = sortedTopics
    .slice()
    .reverse()
    .filter(t =>
      hasPerformanceData
        ? t.avgEngagementRate !== null && !strongTopics.some(s => s.topic === t.topic)
        : t.rejectedCount > 0 || t.editedCount > t.approvedCount
    )
    .slice(0, 5)
  const repeatedTopics = topicInsights
    .filter(t => t.postCount >= 2)
    .map(t => ({ topic: t.topic, count: t.postCount }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)

  // Hook patterns (F1–F20 classifier)
  const hookBuckets = new Map<
    string,
    { formulaId: HookPatternInsight['formulaId']; formulaName: string; items: LinkedInAnalyticsDraftInput[] }
  >()
  let questionOpeners = 0
  let bulletPosts = 0
  let totalWords = 0
  let totalHashtags = 0
  const lengthMap = new Map<string, LinkedInAnalyticsDraftInput[]>()
  const classifiedIds: string[] = []

  for (const d of drafts) {
    const fullText = [d.hook, d.body, d.cta].filter(Boolean).join('\n\n')
    const hookInfo = classifyLinkedInHook(fullText)
    classifiedIds.push(hookInfo.formulaId)
    if (hookInfo.opensWithQuestion) questionOpeners++
    if (/^\s*(?:•|-|\*|→|\d+\.)\s+/m.test(d.body)) bulletPosts++
    const words = wordCount(fullText)
    totalWords += words
    totalHashtags += d.hashtags?.length ?? 0

    const entry = hookBuckets.get(hookInfo.formulaId) ?? {
      formulaId: hookInfo.formulaId,
      formulaName: hookInfo.formulaName,
      items: []
    }
    entry.items.push(d)
    hookBuckets.set(hookInfo.formulaId, entry)

    const bucket = lengthBucket(words)
    const list = lengthMap.get(bucket) ?? []
    list.push(d)
    lengthMap.set(bucket, list)
  }

  const hookPatterns: HookPatternInsight[] = Array.from(hookBuckets.values())
    .map(entry => ({
      formulaId: entry.formulaId,
      formulaName: entry.formulaName,
      count: entry.items.length,
      approvedCount: entry.items.filter(i => APPROVED_STATUSES.has(i.status)).length,
      rejectedCount: entry.items.filter(i => i.status === 'rejected').length,
      avgEngagementRate: nullableAverage(
        entry.items.map(i => engagementRate(i.metrics))
      )
    }))
    .sort((a, b) => b.count - a.count)

  const lengthBuckets: FormatInsight[] = Array.from(lengthMap.entries()).map(
    ([bucket, items]) => ({
      bucket,
      count: items.length,
      approvedCount: items.filter(i => APPROVED_STATUSES.has(i.status)).length,
      avgEngagementRate: nullableAverage(items.map(i => engagementRate(i.metrics)))
    })
  )

  const hookDiversity = measureHookDiversity(
    classifiedIds.filter(id => id !== 'unclassified')
  )

  // Research brief cross-reference for opportunities & audience signals
  const coveredTopics = new Set(topicInsights.map(t => t.topic))
  const researchOpportunities = (input.researchBrief?.opportunities ?? [])
    .map(o => o.topic)
    .filter(topic => !coveredTopics.has(topic.toLowerCase()))
    .slice(0, 6)
  const audienceInterestSignals: string[] = []
  if (hasPerformanceData && strongTopics.length > 0) {
    audienceInterestSignals.push(
      `Strongest metric-backed interest around: ${strongTopics.map(t => t.topic).join(', ')}.`
    )
  }
  if (input.researchBrief?.audienceQuestions?.length) {
    audienceInterestSignals.push(
      ...input.researchBrief.audienceQuestions
        .slice(0, 4)
        .map(q => `Searched audience question: "${q}"`)
    )
  }

  // Actionable recommendations (honest about data availability)
  const whatIsWorking: string[] = []
  const whatIsNotWorking: string[] = []
  const topicsToExplore: string[] = [...researchOpportunities]
  const writingImprovements: string[] = []
  const patternsToAvoid: string[] = []

  if (strongTopics.length > 0) {
    whatIsWorking.push(
      hasPerformanceData
        ? `Topics with highest recorded engagement: ${strongTopics.map(t => t.topic).join(', ')}.`
        : `Topics approved most consistently in review: ${strongTopics.map(t => t.topic).join(', ')}.`
    )
  }
  if (weakTopics.length > 0) {
    whatIsNotWorking.push(
      hasPerformanceData
        ? `Lower-performing topics by recorded metrics: ${weakTopics.map(t => t.topic).join(', ')}.`
        : `Topics more frequently edited or rejected: ${weakTopics.map(t => t.topic).join(', ')}.`
    )
  }
  if (repeatedTopics.length > 0) {
    patternsToAvoid.push(
      `Avoid repeating recent topics without a new angle: ${repeatedTopics.map(t => `${t.topic} (${t.count}x)`).join(', ')}.`
    )
  }
  if (drafts.length > 0 && questionOpeners / drafts.length > 0.2) {
    writingImprovements.push(
      'Move opening questions to the closing CTA and lead line 1 with a concrete fact, moment, or number.'
    )
    patternsToAvoid.push('Question-first opening lines as the default hook pattern.')
  }
  if (hookDiversity.diversityRatio < 0.6 && hookDiversity.total >= 3) {
    writingImprovements.push(
      `Diversify hook formulas (diversity ratio ${hookDiversity.diversityRatio}); rotate beyond ${hookDiversity.repeated.map(r => r.formulaId).join(', ')}.`
    )
  }
  if (drafts.length > 0 && editedCount / drafts.length >= 0.5) {
    writingImprovements.push(
      'High manual edit rate detected; tighten voice consistency and remove generic transitions before review.'
    )
  }
  if (!hasPerformanceData) {
    writingImprovements.push(
      'Record manual impressions, reactions, comments, and shares on published LinkedIn posts to unlock true performance analysis.'
    )
  }
  if (commentToReactionRatio !== null && commentToReactionRatio < 0.05) {
    writingImprovements.push(
      'Low comment-to-reaction ratio — test operational closing questions or controlled comparisons (F17/F18).'
    )
  }
  if (topicsToExplore.length === 0 && input.researchBrief?.emergingTopics?.length) {
    topicsToExplore.push(
      ...input.researchBrief.emergingTopics.slice(0, 4).map(t => t.statement)
    )
  }

  return {
    analysisMode,
    analysisLabel,
    analysisCaveat,
    analyzedAt,
    metricsCoverage: {
      totalPublished: published.length,
      withManualMetrics,
      withAutomaticMetrics,
      withoutMetrics: Math.max(0, published.length - draftsWithMetrics.length)
    },
    engagement: {
      postsWithMetrics: draftsWithMetrics.length,
      manualMetricPosts: withManualMetrics,
      automaticMetricPosts: withAutomaticMetrics,
      totalImpressions,
      totalReactions,
      totalComments,
      totalShares,
      avgEngagementRate,
      commentToReactionRatio
    },
    reviewBehavior: {
      totalDrafts: drafts.length,
      approved: approvedCount,
      rejected: rejectedCount,
      published: published.length,
      editedBeforeApproval: editedCount,
      editRate: drafts.length > 0 ? Number((editedCount / drafts.length).toFixed(2)) : null,
      approvalRate: reviewedTotal > 0 ? Number((approvedCount / reviewedTotal).toFixed(2)) : null
    },
    strongTopics,
    weakTopics,
    repeatedTopics,
    hookPatterns,
    lengthBuckets,
    writingStyleSummary: {
      avgWords: drafts.length > 0 ? Math.round(totalWords / drafts.length) : 0,
      avgHashtags: drafts.length > 0 ? Number((totalHashtags / drafts.length).toFixed(1)) : 0,
      questionOpenerShare: drafts.length > 0 ? Number((questionOpeners / drafts.length).toFixed(2)) : 0,
      bulletPostShare: drafts.length > 0 ? Number((bulletPosts / drafts.length).toFixed(2)) : 0,
      sampleHighPerformers: input.samples.filter(s => s.performedWell).length
    },
    audienceInterestSignals,
    contentOpportunities: researchOpportunities,
    recommendations: {
      whatIsWorking,
      whatIsNotWorking,
      topicsToExplore,
      writingImprovements,
      patternsToAvoid
    }
  }
}

/** Compact prompt block for Phase 3 goals & ideation (explicitly states mode). */
export function renderAnalyticsForPrompt(
  report: LinkedInAnalyticsReport | null | undefined
): string {
  if (!report) return ''
  const lines = [
    `Mode: ${report.analysisLabel}`,
    `Note: ${report.analysisCaveat}`,
    `Review stats: ${report.reviewBehavior.totalDrafts} drafts (${report.reviewBehavior.approved} approved, ${report.reviewBehavior.rejected} rejected, ${report.reviewBehavior.published} published, ${report.reviewBehavior.editedBeforeApproval} edited)`
  ]
  if (report.recommendations.whatIsWorking.length > 0) {
    lines.push(`Working: ${report.recommendations.whatIsWorking.join(' | ')}`)
  }
  if (report.recommendations.whatIsNotWorking.length > 0) {
    lines.push(`Not working: ${report.recommendations.whatIsNotWorking.join(' | ')}`)
  }
  if (report.recommendations.patternsToAvoid.length > 0) {
    lines.push(`Avoid: ${report.recommendations.patternsToAvoid.join(' | ')}`)
  }
  if (report.recommendations.topicsToExplore.length > 0) {
    lines.push(`Opportunities: ${report.recommendations.topicsToExplore.join(' | ')}`)
  }
  return lines.join('\n')
}
