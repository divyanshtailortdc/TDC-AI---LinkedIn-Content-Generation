/** A goal title without case or extra spacing, for comparing. */
function normalizeGoalTitle(title: string): string {
  return title.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** The one rule for "this goal already exists", shared by the form and the save. */
export function hasGoalTitle(existing: string[], title: string): boolean {
  const wanted = normalizeGoalTitle(title)
  return wanted !== '' && existing.some(t => normalizeGoalTitle(t) === wanted)
}

/** A goal title that repeats one in `existing`, as the user is told it. */
export const duplicateGoalMessage = (title: string) =>
  `A goal named "${title.trim()}" already exists.`

/**
 * Why a goal cannot be saved, or null when it can: a title and a key message
 * are required, and the title must not repeat one of `otherTitles`.
 */
export function goalPayloadError(
  goal: { title: string; keyMessage: string },
  otherTitles: string[] = []
): string | null {
  if (!goal.title.trim()) return 'Goal title is required.'
  if (!goal.keyMessage.trim()) {
    return 'The key message to land is required. The agent must know what to prove.'
  }
  if (hasGoalTitle(otherTitles, goal.title)) {
    return duplicateGoalMessage(goal.title)
  }
  return null
}
