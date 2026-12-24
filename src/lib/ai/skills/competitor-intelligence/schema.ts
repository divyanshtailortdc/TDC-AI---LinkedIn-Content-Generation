import { z } from 'zod'

const Evidence = z
  .enum(['observation', 'assumption'])
  .describe(
    'observation: stated in, or directly visible from, the cited sources. assumption: your inference; cite nothing or the sources it is inferred from.'
  )

const SourceRefs = z
  .array(z.string())
  .describe(
    'Source labels from <sources> (S1, S2 ...) that support this. Empty for a pure assumption.'
  )

const FindingSchema = z.object({
  title: z.string().describe('A few words naming it.'),
  detail: z
    .string()
    .describe(
      'One or two sentences, specific to these competitors and this identity.'
    ),
  evidence: Evidence,
  sourceRefs: SourceRefs
})

const CompetitorSchema = z.object({
  competitorRef: z
    .string()
    .describe('The competitor label from <competitors> (C1, C2 ...).'),
  overview: z
    .string()
    .describe(
      'Who they are and what they sell, from the sources. Say "Not enough public content to tell." when the sources do not show it.'
    ),
  positioning: z
    .string()
    .describe(
      'How they position themselves, from their own words where available.'
    ),
  messaging: z.string().describe('The messages they repeat in their content.'),
  themes: z
    .array(FindingSchema)
    .max(5)
    .describe('Topics they post about most often.'),
  formats: z
    .array(FindingSchema)
    .max(4)
    .describe(
      'Content categories and formats they use (guides, case studies, short videos, carousels ...).'
    ),
  audienceProblems: z
    .array(FindingSchema)
    .max(4)
    .describe('Audience problems and questions their content addresses.'),
  engagementNote: z
    .string()
    .nullable()
    .describe(
      'Only when a source itself shows likes, comments, views or shares: what it shows, citing the source label. Null otherwise. Never estimate.'
    ),
  limitations: z
    .array(z.string())
    .max(4)
    .describe('What the sources could not show about this competitor.')
})

const OpportunitySchema = z.object({
  opportunity: z.string().describe('A topic or angle this identity can own.'),
  whyItMatters: z
    .string()
    .describe("Why it matters to this identity's audience and goals."),
  competitorDifferentiation: z
    .string()
    .describe(
      'What competitors do or miss here, and how this identity would be different.'
    ),
  uniqueAngle: z
    .string()
    .describe(
      'The specific angle only this identity could take, from its offerings and expertise.'
    ),
  audienceRelevance: z.string().describe('Which reader group cares and why.'),
  evidence: Evidence,
  sourceRefs: SourceRefs
})

/**
 * The brief is asked for in two calls that run at once: as one schema it
 * exceeds Anthropic's (undocumented) compiled-grammar size limit, and the
 * request is rejected with "The compiled grammar is too large". Each half
 * compiles on its own (probed live 2026-12-23). Probe before adding fields.
 */
export const CompetitorProfilesSchema = z.object({
  competitors: z.array(CompetitorSchema).max(8)
})

export const CompetitorLandscapeSchema = z.object({
  summary: z
    .string()
    .describe(
      'Two to four sentences: the competitive content landscape and where this identity can stand apart.'
    ),
  topThemes: z
    .array(FindingSchema)
    .max(6)
    .describe('Themes several competitors share.'),
  emergingTopics: z
    .array(FindingSchema)
    .max(5)
    .describe('Topics appearing in their recent content.'),
  contentPatterns: z
    .array(FindingSchema)
    .max(5)
    .describe('Recurring patterns in how they write and present content.'),
  audienceInsights: z
    .array(FindingSchema)
    .max(5)
    .describe('What their content reveals about the shared audience.'),
  overlookedTopics: z
    .array(FindingSchema)
    .max(5)
    .describe(
      "Topics this identity's audience needs that competitors leave out or treat thinly."
    ),
  opportunities: z.array(OpportunitySchema).max(6),
  recommendedAngles: z
    .array(z.object({ angle: z.string(), rationale: z.string() }))
    .max(5)
    .describe('Content angles for this identity that do not copy competitors.')
})

/** The two halves merged. Never sent to the model as one schema. */
export const CompetitorBriefSchema = CompetitorLandscapeSchema.extend(
  CompetitorProfilesSchema.shape
)

export type CompetitorBriefOutput = z.infer<typeof CompetitorBriefSchema>
