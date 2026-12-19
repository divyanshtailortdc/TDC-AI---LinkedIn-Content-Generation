import type { LinkedInResearchBrief } from './types'

/**
 * Pure compact renderer turning a cached Phase 1 LinkedInResearchBrief into
 * structured prompt text while preserving verified_fact / observation /
 * assumption labels so downstream skills never overstate evidence.
 */
export function renderResearchBriefForPrompt(
  brief: LinkedInResearchBrief | null | undefined,
  options: { maxPerSection?: number } = {}
): string {
  if (!brief) return ''
  const max = options.maxPerSection ?? 4
  const lines: string[] = [`Summary: ${brief.summary}`]

  const renderSection = (
    heading: string,
    items: LinkedInResearchBrief['industryTrends']
  ) => {
    const slice = items.slice(0, max)
    if (slice.length === 0) return
    lines.push(`\n${heading}:`)
    for (const item of slice) {
      const ref = item.sourceUrls[0] ? ` [source: ${item.sourceUrls[0]}]` : ''
      const date = item.publishedAt ? ` (${item.publishedAt})` : ''
      lines.push(
        `- [${item.classification.toUpperCase()}] ${item.statement}${date} — Why now: ${item.whyItMattersNow}${ref}`
      )
    }
  }

  renderSection('Industry Trends', brief.industryTrends)
  renderSection('Emerging Topics', brief.emergingTopics)
  renderSection('Customer Problems', brief.customerProblems)
  renderSection('Market Developments', brief.marketDevelopments)

  if (brief.contentStyles.length > 0) {
    lines.push('\nObserved LinkedIn Content Styles & Hooks:')
    for (const style of brief.contentStyles.slice(0, max)) {
      lines.push(`- [${style.classification.toUpperCase()}] ${style.pattern} (${style.kind}): ${style.description}`)
    }
  }

  if (brief.opportunities.length > 0) {
    lines.push('\nResearch-Backed Opportunities:')
    for (const opp of brief.opportunities.slice(0, max)) {
      const offer = opp.linkedOffering ? ` [offering: ${opp.linkedOffering}]` : ''
      lines.push(
        `- [${opp.classification.toUpperCase()}] ${opp.topic}${offer} — Angle: ${opp.suggestedAngle}`
      )
    }
  }

  return lines.join('\n')
}
