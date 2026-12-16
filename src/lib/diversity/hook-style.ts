/**
 * How a post opens, read from its first sentence in code. Close enough to
 * count an account's habits ("seven of the last ten posts opened with a
 * question") and to check that a draft opened the way it was asked to; not a
 * judgment of quality. English only: an opening in another language reads as
 * a plain statement.
 */

export const HOOK_STYLES = [
  'question',
  'statistic',
  'contrarian',
  'promise',
  'story',
  'personal',
  'dialogue',
  'direct_address',
  'scene',
  'pov',
  'statement'
] as const
export type HookStyle = (typeof HOOK_STYLES)[number]

/** How each style reads, for prompts and the Learning page. */
export const HOOK_STYLE_GUIDE: Record<HookStyle, string> = {
  question: 'a sharp question this reader wants answered',
  statistic: 'one specific figure from the evidence, stated plainly',
  contrarian: 'a claim that goes against what this reader assumes',
  promise: 'what the reader gets from the post (a short list, a method, an answer)',
  story: 'a moment in time: when and where something happened',
  personal: "the author's own admission or lesson, in the first person",
  dialogue: 'a line someone says, in quotation marks',
  direct_address: "the reader's own situation, spoken to as \"you\"",
  scene: 'a concrete, everyday situation the reader recognises, in the present tense',
  pov: 'a "POV:" line that drops the viewer into a situation',
  statement: 'the point itself, as one confident plain statement'
}

export const HOOK_STYLE_LABELS: Record<HookStyle, string> = {
  question: 'Question',
  statistic: 'Figure',
  contrarian: 'Contrarian claim',
  promise: 'Promise',
  story: 'Story moment',
  personal: 'Personal',
  dialogue: 'Quote',
  direct_address: '"You"',
  scene: 'Scene',
  pov: 'POV',
  statement: 'Statement'
}

export const isHookStyle = (value: unknown): value is HookStyle =>
  typeof value === 'string' && (HOOK_STYLES as readonly string[]).includes(value)

/** The first sentence (or line) of a text, without list markers or emoji. */
export function firstSentence(text: string): string {
  const line =
    text
      .split(/\n/)
      .map(l => l.trim())
      .find(Boolean) ?? ''
  const cleaned = line
    .replace(/^[\s\p{Extended_Pictographic}‍️•*\-–—>#]+/u, '')
    .trim()
  const end = cleaned.search(/(?<=[.!?…])\s|(?<=[.!?…])$/)
  return (end > 0 ? cleaned.slice(0, end) : cleaned).trim()
}

const NUMBER_WORDS =
  '(?:\\d+|two|three|four|five|six|seven|eight|nine|ten|a few|the \\d+)'
const PROMISE = new RegExp(
  `^(?:here(?:'s|’s| is| are)\\s+(?:how|what|why|the|my|our|\\d)|how to\\b|${NUMBER_WORDS}\\s+(?:\\w+\\s+)?(?:ways|things|lessons|mistakes|reasons|tips|steps|signs|questions|rules|habits|ideas|truths|myths|tools|tricks|secrets)\\b)`,
  'i'
)
const CONTRARIAN =
  /^(?:most\s|everyone\s|everybody\s|nobody\s|no one\s|stop\b|forget\b|unpopular opinion|hot take|controversial|the (?:biggest )?myth|you don['’]t need|you do not need|you['’]re (?:doing|wrong)|we need to stop|it['’]s time to stop|don['’]t\s|never\s)|\b(?:is|are) (?:overrated|a myth|dead|broken|wrong|a lie|not the problem)\b|\bwrong about\b/i
const STORY =
  /^(?:last\s+(?:week|month|year|night|monday|tuesday|wednesday|thursday|friday|saturday|sunday|quarter)|yesterday|this (?:morning|week|month|year)|earlier today|today\b|tonight\b|in (?:19|20)\d\d|(?:\d+|a few|two|three) (?:years|months|weeks|days|hours) ago|years ago|once\b|the day\b|the first time\b|when (?:i|we)\b|it was\b|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|at \d)/i
const PERSONAL =
  /^(?:i|we)(?:['’](?:ve|m|ll|d))?\s+(?:used to|was|were|am|have|had|made|got|lost|failed|messed|learned|learnt|spent|quit|never|finally|almost|confess|admit|still|just|did|didn['’]t|thought|believed|hired|fired|built|started|tried|stopped|realised|realized)\b|^(?:confession|true story|my (?:biggest|first|worst|best))\b/i
const DIRECT = /^(?:you\b|your\b|if you\b|imagine\b|picture this\b|ever notice|you['’](?:re|ve|ll|d)\b)/i
const QUESTION_START =
  /^(?:what|why|how|when|where|who|which|whose|is|are|do|does|did|can|could|would|should|will|have|has|ever|isn['’]t|aren['’]t|don['’]t|doesn['’]t)\b/i
const SCENE =
  /^(?:(?:the|a|an|your|every)\s+(?:\w+\s+){0,3}(?:is|are|sits|sit|hits|lands|arrives|arrive|opens|rings|buzzes|pings|smells|waits|wait|piles|stares|glows|lights)\b|(?:it['’]s|it is)\s+(?:\d|one|two|three|monday|tuesday|wednesday|thursday|friday|saturday|sunday|midnight|noon|morning|evening|late|early)\b)/i

/** The style of an opening line. */
export function hookStyleOf(hook: string): HookStyle {
  const first = firstSentence(hook)
  if (!first) return 'statement'
  const lower = first.toLowerCase()
  if (/^pov\b/i.test(first)) return 'pov'
  if (/^["“'‘«]/.test(first) && /["”'’»]/.test(first.slice(1))) return 'dialogue'
  if (PROMISE.test(first)) return 'promise'
  if (first.endsWith('?') || (QUESTION_START.test(first) && first.includes('?')))
    return 'question'
  if (CONTRARIAN.test(first)) return 'contrarian'
  if (STORY.test(first)) return 'story'
  if (PERSONAL.test(first)) return 'personal'
  // A figure the opening leans on: a percentage, money, or a number of things.
  if (/(?:\d[\d,.]*\s?(?:%|percent|x\b|k\b|m\b|bn\b|million|billion|crore|lakh))|(?:[$€£₹¥]\s?\d)|(?:\b\d[\d,.]{1,}\b)/i.test(lower))
    return 'statistic'
  if (DIRECT.test(first)) return 'direct_address'
  if (SCENE.test(first)) return 'scene'
  return 'statement'
}

/** How often each style opens the given hooks, most used first. */
export function hookStyleCounts(hooks: string[]): Array<{ style: HookStyle; count: number }> {
  const counts = new Map<HookStyle, number>()
  for (const hook of hooks) {
    if (!hook.trim()) continue
    const style = hookStyleOf(hook)
    counts.set(style, (counts.get(style) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([style, count]) => ({ style, count }))
    .sort((a, b) => b.count - a.count)
}

/**
 * How varied a set of openings is, 0 to 1: the entropy of their styles over
 * the most it could be for that many openings. One style throughout is 0;
 * every opening a different style is 1.
 */
export function hookVariety(hooks: string[]): number {
  const counts = hookStyleCounts(hooks)
  const total = counts.reduce((sum, c) => sum + c.count, 0)
  if (total < 2) return 1
  const entropy = counts.reduce((sum, { count }) => {
    const p = count / total
    return sum - p * Math.log2(p)
  }, 0)
  const max = Math.log2(Math.min(total, HOOK_STYLES.length))
  return max > 0 ? Math.round((entropy / max) * 100) / 100 : 1
}
