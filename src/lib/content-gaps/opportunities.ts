import type { CompetitorIntelligenceBrief } from '@/lib/competitors/types'
import type { IdeaOpportunity } from './types'

/**
 * Turns the tagging skill's links into the opportunity each idea carries
 * (ideas.opportunity). Pure: unknown labels and "none" give nothing, and
 * every field but the idea's own differentiation is copied from the
 * verified brief, never from the model.
 */

export interface TaggableIdea {
  /** I1, I2 ... */
  ref: string
  title: string
  thesis: string
  angle?: string | null
}

export function linkIdeaOpportunities(
  links: Array<{
    ideaRef: string
    opportunityRef: string
    differentiation: string
  }>,
  ideas: TaggableIdea[],
  brief: CompetitorIntelligenceBrief,
  briefAt: string
): Map<string, IdeaOpportunity> {
  const refs = new Set(ideas.map(i => i.ref.toUpperCase()))
  const byId = new Map(brief.opportunities.map(o => [o.id.toUpperCase(), o]))
  const out = new Map<string, IdeaOpportunity>()
  for (const link of links) {
    const ideaRef = link.ideaRef.trim().toUpperCase()
    if (!refs.has(ideaRef) || out.has(ideaRef)) continue
    const o = byId.get(link.opportunityRef.trim().toUpperCase())
    if (!o) continue
    out.set(ideaRef, {
      opportunityId: o.id,
      opportunity: o.opportunity,
      whyItMatters: o.whyItMatters,
      competitorDifferentiation: o.competitorDifferentiation,
      uniqueAngle: o.uniqueAngle,
      audienceRelevance: o.audienceRelevance,
      sourceUrls: o.sourceUrls,
      ideaDifferentiation: link.differentiation.trim(),
      briefAt
    })
  }
  return out
}

/** Tags in memory, then the caller saves; never throws, so a run never fails for it. */
export async function opportunitiesFor<T>(
  items: T[],
  toTaggable: (item: T, ref: string) => TaggableIdea,
  tag: (ideas: TaggableIdea[]) => Promise<Map<string, IdeaOpportunity>>
): Promise<Array<IdeaOpportunity | null>> {
  try {
    const ideas = items.map((item, i) => toTaggable(item, `I${i + 1}`))
    const map = await tag(ideas)
    return ideas.map(i => map.get(i.ref.toUpperCase()) ?? null)
  } catch (err) {
    console.warn(
      'Could not tag ideas with competitor opportunities; saving them without:',
      err
    )
    return items.map(() => null)
  }
}
