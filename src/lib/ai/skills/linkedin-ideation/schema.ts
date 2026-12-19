import { z } from 'zod'
import { HOOK_FORMULA_IDS } from '@/lib/linkedin-hooks/formulas'
import { EVIDENCE_CLASSIFICATIONS } from '@/lib/linkedin-insights/types'

export const LINKEDIN_CONTENT_STYLES = [
  'personal_lesson',
  'industry_insight',
  'educational',
  'contrarian_perspective',
  'problem_solution',
  'case_study_style',
  'practical_guide',
  'industry_observation',
  'business_lesson',
  'trending_analysis'
] as const

export type LinkedInContentStyle = (typeof LINKEDIN_CONTENT_STYLES)[number]

const SupportingEvidenceSchema = z.object({
  claim: z.string(),
  classification: z.enum(EVIDENCE_CLASSIFICATIONS),
  sourceUrl: z.string().describe('Exact URL/ref from the provided research brief or Knowledge Base, or empty string.')
})

const StorySpineSchema = z.object({
  moment: z.string().describe('One specific moment, dated event, or concrete observation (never a generic category).'),
  tension: z.string().describe('What broke, surprised, or challenged the default expectation.'),
  turn: z.string().describe('The decision, shift, or insight that changed the picture.'),
  evidence: z.string().describe('The grounded fact, mechanism, or checkable proof behind the point.'),
  takeaway: z.string().describe('One plain closing thought a reader can apply or debate.')
})

export const LinkedInIdeaItemSchema = z.object({
  topic: z.string().describe('Specific topic — one concrete moment or observation, never a broad category.'),
  targetAudience: z.string().describe('Exact reader segment this idea speaks to.'),
  contentObjective: z.string().describe('What the post aims to earn (e.g. saves, qualified comments, reposts, trust).'),
  angle: z.string().describe('Distinct perspective or argument that separates this from generic advice.'),
  contentStyle: z.enum(LINKEDIN_CONTENT_STYLES),
  hookDirection: z.string().describe('Direction for the opening line (avoid default question openers).'),
  suggestedHookFormula: z.enum(HOOK_FORMULA_IDS).describe('Recommended F1–F20 formula from the allowed rotation.'),
  storySpine: StorySpineSchema,
  whyNow: z.string().describe('Why this idea is relevant right now.'),
  supportingEvidence: z.array(SupportingEvidenceSchema).max(4),
  suggestedCta: z.string().describe('Natural, low-friction CTA tied to the thesis (no engagement bait).'),
  relatedGoal: z.string().describe('Exact title of the active LinkedIn goal this idea serves.'),
  needsPersonalInput: z
    .boolean()
    .describe('True if writing this post well requires a real personal story or opinion the author has not yet supplied.')
})

export const LinkedInIdeationModelSchema = z.object({
  ideas: z.array(LinkedInIdeaItemSchema).min(1).max(12)
})

export type LinkedInIdeaItem = z.infer<typeof LinkedInIdeaItemSchema>
