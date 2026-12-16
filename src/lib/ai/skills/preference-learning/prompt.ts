import { HOOK_STYLE_LABELS, isHookStyle } from '@/lib/diversity/hook-style'
import { getPlatform, isPlatformId } from '@/lib/platforms'
import {
  PREFERENCE_CATEGORY_LABELS,
  type EditFeatures,
  type LearningSignalKind,
  type PreferenceCategory,
  type PreferenceStatus
} from '@/lib/learning/types'

/**
 * Turning a batch of an author's feedback into writing preferences. The
 * model judges each piece (a general preference, or about that piece only)
 * and proposes preferences with the feedback they rest on; code decides what
 * is followed (src/lib/learning/merge.ts). Pure, so it is tested as text.
 */

export const PREFERENCE_LEARNING_INSTRUCTIONS = `You read an author's feedback on content an AI wrote for them (edits they made, what they asked for when rewriting, why they rejected something, what they approved) and decide what it teaches about how they want their content written. You keep their writing preferences: short, general instructions a writer follows on every future piece.

JUDGE EACH PIECE OF FEEDBACK (S labels)
- preference: it shows how the author wants content in general: tone, wording, openings, structure, length, formatting, calls to action, or which topics and angles they want. A change to wording, tone or structure that would make sense on other pieces is this, as is most of what an author asks for when rewriting.
- one_off: it is about that piece only: correcting a fact, figure, name, date, link or product; adding something only that piece needed; a request tied to that piece's subject. These never become preferences.
- unclear: you cannot tell what the author wanted, or the changes pull in different directions.

PROPOSE PREFERENCES
- Each is an instruction a writer can follow on any future piece: at most 30 words, plain, specific. Good: "Open on a concrete moment, never a question." "End without a question to the reader." "Keep the tone dry: no exclamation marks or hype words." "Write about what the reader does, not about the company."
- Never name one piece's subject, figures, names, products or links in a preference.
- Base each only on feedback you judged a preference, and list every piece of feedback it rests on as evidence. Several pieces showing the same thing are one preference with all of them as evidence.
- When it confirms or sharpens a known preference (P labels), give that label in existing instead of writing a new one; change its wording only when the new feedback makes it more precise.
- explicit is true only when the author's own words state it as a general rule ("never", "always", "stop", "don't use...", "I prefer..."). An edit is never explicit.
- contradicts lists known preferences the new feedback goes against: the author did the opposite.
- Never propose anything meaning the same as a preference the author turned off.
- Do not restate the author's set voice, or general good-writing advice the feedback does not show.
- surfaces: "ideas" (what to write about, angles), "posts" (social posts), "blogs" (blogs and articles); leave empty to use the category's usual ones.
- platforms: empty, unless every piece of its evidence is about one platform and the preference plainly concerns that platform only; then that platform's id as given.
- Propose nothing when the feedback shows nothing general. Fewer, sharper preferences beat many vague ones.`

const STATUS_WORDS: Record<PreferenceStatus, string> = {
  active: 'followed',
  candidate: 'seen once, waiting',
  off: 'turned off',
  retired: 'retired'
}

const KIND_WORDS: Record<LearningSignalKind, string> = {
  post_edit: 'edit of',
  post_instruction: 'rewrite request for',
  post_approved: 'approved',
  post_rejected: 'rejected',
  idea_approved: 'approved idea',
  idea_rejected: 'rejected idea',
  blog_edit: 'edit of a blog or article',
  blog_instruction: 'rewrite request for a blog or article'
}

export interface PromptPreference {
  label: string
  category: PreferenceCategory
  rule: string
  status: PreferenceStatus
  support: number
}

export interface PromptSignal {
  label: string
  kind: LearningSignalKind
  platform: string | null
  before: string | null
  after: string | null
  note: string | null
  features: EditFeatures | null
}

const platformName = (id: string | null) =>
  !id ? '' : id === 'blog' ? 'blog' : isPlatformId(id) ? getPlatform(id).name : id

const quote = (text: string, max = 280) => `"${text.replace(/\s+/g, ' ').trim().slice(0, max)}"`

/** What changed in an edit, in a line: the facts code measured. */
function editFacts(f: EditFeatures): string {
  const facts = [`${Math.round(f.changeRatio * 100)}% of the words changed`]
  if (f.charsBefore > 0) {
    const change = (f.charsAfter - f.charsBefore) / f.charsBefore
    if (Math.abs(change) >= 0.1) facts.push(`${Math.round(Math.abs(change) * 100)}% ${change < 0 ? 'shorter' : 'longer'}`)
  }
  if (f.hookChanged && f.hookStyleBefore !== f.hookStyleAfter) {
    const label = (s: string) => (isHookStyle(s) ? HOOK_STYLE_LABELS[s].toLowerCase() : s)
    facts.push(`opening rewritten from ${label(f.hookStyleBefore)} to ${label(f.hookStyleAfter)}`)
  } else if (f.hookChanged) facts.push('opening rewritten')
  if (f.emojiAfter !== f.emojiBefore) facts.push(`emoji ${f.emojiBefore} → ${f.emojiAfter}`)
  if (f.hashtagsAfter !== f.hashtagsBefore) facts.push(`hashtags ${f.hashtagsBefore} → ${f.hashtagsAfter}`)
  if (f.exclaimAfter !== f.exclaimBefore) facts.push(`exclamation marks ${f.exclaimBefore} → ${f.exclaimAfter}`)
  if (f.factual) facts.push('only figures, names or links changed')
  return facts.join('; ')
}

function renderSignal(s: PromptSignal): string {
  const where = platformName(s.platform)
  const what =
    s.kind === 'post_edit' || s.kind === 'post_instruction' || s.kind === 'post_approved' || s.kind === 'post_rejected'
      ? `${KIND_WORDS[s.kind]} a${where ? ` ${where}` : ''} post`
      : KIND_WORDS[s.kind]
  const lines = [`${s.label} · ${what}`]
  if (s.features && (s.kind === 'post_edit' || s.kind === 'blog_edit')) {
    lines[0] += ` · ${editFacts(s.features)}`
    if (s.kind === 'blog_edit' && s.before && s.after && s.before !== s.after) {
      lines.push(`  title: ${quote(s.before, 160)} → ${quote(s.after, 160)}`)
    }
    for (const h of s.features.hunks.slice(0, 4)) {
      if (h.before && h.after) lines.push(`  changed: ${quote(h.before)} → ${quote(h.after)}`)
      else if (h.before) lines.push(`  cut: ${quote(h.before)}`)
      else lines.push(`  added: ${quote(h.after)}`)
    }
    if (s.features.removed.length > 0) {
      lines.push(`  phrases cut: ${s.features.removed.slice(0, 6).map(p => quote(p, 60)).join(', ')}`)
    }
    return lines.join('\n')
  }
  if (s.note) lines.push(`  in their words: ${quote(s.note, 400)}`)
  if (s.before) {
    lines.push(
      s.kind === 'idea_approved' || s.kind === 'idea_rejected'
        ? `  idea: ${quote(s.before, 300)}`
        : `  it began: ${quote(s.before, 220)}`
    )
  }
  return lines.join('\n')
}

export function buildPreferenceLearningPrompt(input: {
  author: string
  platforms: string[]
  voice: string | null
  known: PromptPreference[]
  off: string[]
  signals: PromptSignal[]
}): string {
  const known = input.known.length
    ? input.known
        .map(p => `${p.label} [${PREFERENCE_CATEGORY_LABELS[p.category].toLowerCase()} · ${STATUS_WORDS[p.status]} · ${p.support} piece${p.support === 1 ? '' : 's'}] ${p.rule}`)
        .join('\n')
    : '(none yet)'
  const platforms = input.platforms.map(id => `${platformName(id)} (${id})`).join(', ')
  return `AUTHOR: ${input.author}${platforms ? `\nPOSTS ON: ${platforms}` : ''}${
    input.voice ? `\nVOICE THEY SET (already followed; do not restate it): ${input.voice}` : ''
  }

KNOWN PREFERENCES
${known}
${input.off.length ? `\nTURNED OFF BY THE AUTHOR — never propose these, or anything meaning the same:\n${input.off.map(r => `- ${r}`).join('\n')}\n` : ''}
NEW FEEDBACK
${input.signals.map(renderSignal).join('\n\n')}

Judge every piece of new feedback, then propose the preferences it shows.`
}
