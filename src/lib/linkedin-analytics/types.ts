import type { HookFormulaId } from '@/lib/linkedin-hooks/formulas'
import type { LinkedInResearchBrief } from '@/lib/linkedin-insights/types'
import type { PostMetricsSource } from '@/db/schema'

export type { PostMetricsSource }

export type LinkedInAnalyticsMode =
  | 'performance_analysis'
  | 'content_pattern_analysis'

export interface PostMetricEntry {
  publicationId?: string | null
  draftId?: string | null
  source: PostMetricsSource
  impressions: number | null
  reactions: number | null
  comments: number | null
  shares: number | null
  recordedAt: string
  notes?: string | null
}

export interface LinkedInAnalyticsDraftInput {
  id: string
  status: string
  hook: string
  body: string
  cta?: string | null
  hashtags?: string[] | null
  topic?: string | null
  wasEdited: boolean
  isPublished: boolean
  publishedAt?: string | null
  publicationId?: string | null
  metrics?: PostMetricEntry | null
}

export interface LinkedInAnalyticsSampleInput {
  content: string
  performedWell: boolean
  engagementNote?: string | null
}

export interface LinkedInAnalyticsInput {
  drafts: LinkedInAnalyticsDraftInput[]
  samples: LinkedInAnalyticsSampleInput[]
  researchBrief?: LinkedInResearchBrief | null
  analyzedAt?: string
}

export interface TopicInsight {
  topic: string
  postCount: number
  approvedCount: number
  rejectedCount: number
  editedCount: number
  publishedWithMetrics: number
  avgEngagementRate: number | null
  avgTotalEngagement: number | null
}

export interface HookPatternInsight {
  formulaId: HookFormulaId | 'unclassified'
  formulaName: string
  count: number
  approvedCount: number
  rejectedCount: number
  avgEngagementRate: number | null
}

export interface FormatInsight {
  bucket: string
  count: number
  approvedCount: number
  avgEngagementRate: number | null
}

export interface EngagementBreakdown {
  postsWithMetrics: number
  manualMetricPosts: number
  automaticMetricPosts: number
  totalImpressions: number | null
  totalReactions: number | null
  totalComments: number | null
  totalShares: number | null
  avgEngagementRate: number | null
  commentToReactionRatio: number | null
}

export interface ReviewBehaviorBreakdown {
  totalDrafts: number
  approved: number
  rejected: number
  published: number
  editedBeforeApproval: number
  editRate: number | null
  approvalRate: number | null
}

export interface LinkedInAnalyticsRecommendations {
  whatIsWorking: string[]
  whatIsNotWorking: string[]
  topicsToExplore: string[]
  writingImprovements: string[]
  patternsToAvoid: string[]
}

export interface LinkedInAnalyticsReport {
  analysisMode: LinkedInAnalyticsMode
  /** Clear human-readable label distinguishing real metrics from pattern analysis. */
  analysisLabel: string
  analysisCaveat: string
  analyzedAt: string
  metricsCoverage: {
    totalPublished: number
    withManualMetrics: number
    withAutomaticMetrics: number
    withoutMetrics: number
  }
  engagement: EngagementBreakdown
  reviewBehavior: ReviewBehaviorBreakdown
  strongTopics: TopicInsight[]
  weakTopics: TopicInsight[]
  repeatedTopics: Array<{ topic: string; count: number }>
  hookPatterns: HookPatternInsight[]
  lengthBuckets: FormatInsight[]
  writingStyleSummary: {
    avgWords: number
    avgHashtags: number
    questionOpenerShare: number
    bulletPostShare: number
    sampleHighPerformers: number
  }
  audienceInterestSignals: string[]
  contentOpportunities: string[]
  recommendations: LinkedInAnalyticsRecommendations
}
