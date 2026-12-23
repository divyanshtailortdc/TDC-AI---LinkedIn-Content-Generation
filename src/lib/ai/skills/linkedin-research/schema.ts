import { z } from 'zod'
import { EVIDENCE_CLASSIFICATIONS } from '@/lib/linkedin-insights/types'

const FindingItemSchema = z.object({
  statement: z
    .string()
    .describe('A specific, non-generic finding grounded in the provided sources or clearly labeled as an assumption.'),
  classification: z
    .enum(EVIDENCE_CLASSIFICATIONS)
    .describe(
      'verified_fact ONLY when citing a [PAGE VERIFIED], [KNOWLEDGE BASE], or [IDENTITY OWN] factual source with an exact excerpt; observation for snippet-only, social, forum, or directional signals; assumption for inferences.'
    ),
  whyItMattersNow: z
    .string()
    .describe('Why this matters right now for the selected identity, its audience, and its offerings.'),
  sourceUrls: z
    .array(z.string())
    .describe('Exact URLs/refs copied verbatim from the provided source list. Empty for assumptions.'),
  excerpt: z
    .string()
    .optional()
    .describe('Verbatim quote copied character-for-character from a [PAGE VERIFIED] or [KNOWLEDGE BASE] source.')
})

const StyleObservationSchema = z.object({
  pattern: z.string().describe('Short name of the LinkedIn content style, storytelling format, or hook pattern.'),
  kind: z.enum(['content_style', 'storytelling', 'hook_pattern']),
  description: z.string().describe('What was observed and how it applies to this identity on LinkedIn.'),
  classification: z.enum(EVIDENCE_CLASSIFICATIONS),
  sourceUrls: z.array(z.string()).describe('Exact URLs/refs from the provided source list.')
})

const OpportunitySchema = z.object({
  topic: z.string().describe('Specific content opportunity tailored to this identity.'),
  audienceRelevance: z.string().describe('Why the target LinkedIn audience cares about this topic.'),
  suggestedAngle: z.string().describe('Distinct angle or perspective grounded in the identity expertise.'),
  linkedOffering: z.string().optional().describe('Name of an active offering this connects to, when applicable.'),
  classification: z.enum(EVIDENCE_CLASSIFICATIONS),
  supportingFindingIds: z
    .array(z.string())
    .describe('IDs referencing findings in the brief (e.g. trend-1, problem-2, market-1, topic-1).'),
  sourceUrls: z.array(z.string()).describe('Exact URLs/refs from the provided source list.')
})

export const LinkedInResearchBriefSchema = z.object({
  summary: z
    .string()
    .describe('Concise 2-4 sentence executive summary of the LinkedIn research brief for this identity.'),
  industryTrends: z.array(FindingItemSchema).max(6),
  emergingTopics: z.array(FindingItemSchema).max(6),
  customerProblems: z.array(FindingItemSchema).max(6),
  marketDevelopments: z.array(FindingItemSchema).max(6),
  contentStyles: z.array(StyleObservationSchema).max(6),
  opportunities: z.array(OpportunitySchema).max(8)
})

export type LinkedInResearchBriefOutput = z.infer<
  typeof LinkedInResearchBriefSchema
>
