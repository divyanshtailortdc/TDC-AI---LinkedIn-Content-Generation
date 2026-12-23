import { getPlatform } from '@/lib/platforms'

/**
 * Turning a platform's best and weakest posts into lessons for the writer.
 * The model compares what the posts say and how they say it; code has
 * already ranked them and measured post type, length, opening and timing,
 * and decides which lessons stand (src/lib/performance/learn.ts). Pure, so
 * it is tested as text.
 */

export const PERFORMANCE_LESSONS_INSTRUCTIONS = `You compare an account's best-performing and weakest-performing social posts on one platform and say what sets the better ones apart, so the next posts can do more of it. Every post was compared with this account's own usual results, never with other accounts.

WHAT TO LOOK FOR
- topic: the subjects the audience responded to, or ignored. Name the kind of subject, never one post's product, offer, event or figures.
- angle: the point of view: a customer's result, a behind-the-scenes look, a how-to, an opinion against the grain, a story, an announcement.
- opening: how the first line works: a concrete moment, a figure, a question, a bold claim, a "you" line.
- format: text only, an image, a carousel or a video (the post type is given).
- length, structure: short or long; a list, one-line paragraphs, connected paragraphs.
- cta: how the post closes: a question to the reader, a link, a plain ending, a hard sell.
- tone: plain or playful, confident or modest, selling or helping.

RULES
- A lesson must show in at least two posts on the same side, and not equally on the other side. "do" lessons rest on T posts; "avoid" lessons rest on W posts. List every post it rests on as evidence.
- Explain each with the posts' own numbers in why. Never invent a number, a reason the network favours something, or what an audience "loves".
- The labels (T1, W2…) are only for evidence; the author never sees them. In summary, lesson and why, say "the three best posts" or "two of the weaker posts" instead.
- Write each lesson as an instruction for any future post on this platform: at most 25 words, plain, specific. Good: "Lead with one customer's before-and-after, in their words." "Skip announcement posts with no story behind them." Bad: "Post engaging content." "Use more emojis because the algorithm likes them."
- Timing (day, hour) is measured separately; do not write timing lessons.
- Never repeat or rephrase a lesson the author turned off.
- Fewer, sharper lessons beat many vague ones. When the better and weaker posts differ in nothing you can name, return no lessons.`

export interface PromptPost {
  /** T1… for the better posts, W1… for the weaker. */
  label: string
  postType: string
  /** Its score against the account's usual: 2.1 = 2.1× the usual. */
  relative: number
  numbers: string
  topic: string | null
  text: string
}

/** The most of a post's text the model reads. */
const MAX_POST_CHARS = 1200

export function buildPerformanceLessonsPrompt(input: {
  account: string
  platform: string
  measure: string
  top: PromptPost[]
  weak: PromptPost[]
  /** Code-measured facts (statFacts). */
  facts: string[]
  /** Lessons the author turned off. */
  off: string[]
}): string {
  const platform = getPlatform(input.platform)
  const post = (p: PromptPost) =>
    [
      `${p.label} — ${p.postType}, ${p.relative}× the usual (${p.numbers})${p.topic ? `; idea: ${p.topic}` : ''}`,
      '"""',
      p.text.length > MAX_POST_CHARS ? `${p.text.slice(0, MAX_POST_CHARS)}…` : p.text,
      '"""'
    ].join('\n')
  const sections = [
    `ACCOUNT: ${input.account}`,
    `PLATFORM: ${platform.name}`,
    `COMPARED ON: ${input.measure}`,
    `BETTER POSTS (best first):\n\n${input.top.map(post).join('\n\n')}`,
    `WEAKER POSTS (weakest last):\n\n${input.weak.map(post).join('\n\n')}`
  ]
  if (input.facts.length > 0) {
    sections.push(
      `MEASURED OVER ALL POSTS WITH RESULTS (context only; do not restate):\n${input.facts.map(f => `- ${f}`).join('\n')}`
    )
  }
  if (input.off.length > 0) {
    sections.push(
      `LESSONS THE AUTHOR TURNED OFF — never propose these or anything meaning the same:\n${input.off.map(l => `- ${l}`).join('\n')}`
    )
  }
  sections.push('Return the summary and the lessons.')
  return sections.join('\n\n')
}
