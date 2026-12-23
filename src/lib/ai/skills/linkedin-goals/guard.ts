import type { LinkedInGoalSuggestion } from './schema'

const normalize = (value: string): string =>
  value.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim()

const tokens = (value: string): Set<string> =>
  new Set(normalize(value).split(' ').filter(w => w.length > 2))

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const w of a) if (b.has(w)) shared++
  return shared / (a.size + b.size - shared)
}

/**
 * Pure guard for LinkedIn goal suggestions:
 * - Drops duplicates vs existing goals and earlier suggestions (exact or >=0.65 token overlap).
 * - Strips any URL not present in allowedUrls.
 * - Drops suggestions whose objectiveType is not in the allowed list.
 */
export function guardLinkedInGoalSuggestions(
  proposed: LinkedInGoalSuggestion[],
  options: {
    existingGoals: string[]
    allowedUrls: Set<string> | Map<string, string>
    objectives: string[]
  }
): { kept: LinkedInGoalSuggestion[]; droppedDuplicates: number; droppedInvalidUrls: number } {
  const allowedUrlSet =
    options.allowedUrls instanceof Map
      ? new Set(options.allowedUrls.values())
      : options.allowedUrls
  const objectiveSet = new Set(options.objectives)

  const seenNormalized = new Set(options.existingGoals.map(normalize).filter(Boolean))
  const seenTokens = options.existingGoals.map(tokens).filter(s => s.size > 0)

  const kept: LinkedInGoalSuggestion[] = []
  let droppedDuplicates = 0
  let droppedInvalidUrls = 0

  for (const item of proposed) {
    const title = item.title.trim()
    if (!title) continue
    if (objectiveSet.size > 0 && !objectiveSet.has(item.objectiveType)) continue

    const norm = normalize(title)
    const itemTokens = tokens(title)
    const isDuplicate =
      seenNormalized.has(norm) ||
      seenTokens.some(prev => jaccard(prev, itemTokens) >= 0.65)
    if (isDuplicate) {
      droppedDuplicates++
      continue
    }

    let targetUrl = item.targetUrl.trim()
    if (targetUrl && !allowedUrlSet.has(targetUrl)) {
      targetUrl = ''
      droppedInvalidUrls++
    }

    seenNormalized.add(norm)
    seenTokens.push(itemTokens)
    kept.push({ ...item, title, targetUrl })
  }

  return { kept, droppedDuplicates, droppedInvalidUrls }
}
