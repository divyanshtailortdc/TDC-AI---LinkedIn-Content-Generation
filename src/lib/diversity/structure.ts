/**
 * The shape a post's body takes, read in code: a list, a run of one-line
 * paragraphs, questions answered in turn, or connected paragraphs. Enough to
 * notice that an account's last six posts were all lists; not a judgment.
 */

export const POST_STRUCTURES = ['list', 'one_liners', 'questions', 'paragraphs'] as const
export type PostStructure = (typeof POST_STRUCTURES)[number]

export const POST_STRUCTURE_LABELS: Record<PostStructure, string> = {
  list: 'List',
  one_liners: 'One-line paragraphs',
  questions: 'Questions and answers',
  paragraphs: 'Paragraphs'
}

/** What to do instead, when one structure has taken over. */
export const STRUCTURE_ALTERNATIVE: Record<PostStructure, string> = {
  list: 'connected paragraphs that build one argument, or one example told from start to finish, with no bullet or numbered list',
  one_liners: 'a few fuller paragraphs of two to four sentences, not a stack of one-line paragraphs',
  questions: 'statements and an example rather than a run of questions',
  paragraphs: 'a tighter shape: short paragraphs, or a short list where the points really are separate'
}

const LIST_LINE = /^\s*(?:[-*•–▪►✅✔☑→]|\d+[.)]|\p{Extended_Pictographic})\s*\S/u

export function structureOf(body: string): PostStructure {
  const lines = body
    .split(/\n/)
    .map(l => l.trim())
    .filter(Boolean)
  if (lines.length === 0) return 'paragraphs'
  if (lines.filter(l => LIST_LINE.test(l)).length >= 3) return 'list'
  const questions = lines.filter(l => /\?\s*$/.test(l)).length
  if (questions >= 3 && questions / lines.length >= 0.3) return 'questions'
  const sentences = (line: string) =>
    line.split(/(?<=[.!?…])\s+/).filter(s => s.trim().length > 0).length
  const single = lines.filter(l => sentences(l) === 1).length
  if (lines.length >= 6 && single / lines.length >= 0.7) return 'one_liners'
  return 'paragraphs'
}

/**
 * The structure that has taken over the recent posts: at least three of the
 * last six, and half of them. Null when none has.
 */
export function dominantStructure(
  bodies: string[]
): { structure: PostStructure; count: number; of: number } | null {
  const recent = bodies.filter(b => b.trim()).slice(0, 6)
  if (recent.length < 3) return null
  const counts = new Map<PostStructure, number>()
  for (const body of recent) {
    const s = structureOf(body)
    counts.set(s, (counts.get(s) ?? 0) + 1)
  }
  const [top] = [...counts.entries()].sort((a, b) => b[1] - a[1])
  if (!top || top[1] < 3 || top[1] / recent.length < 0.5) return null
  return { structure: top[0], count: top[1], of: recent.length }
}
