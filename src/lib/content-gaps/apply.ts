import type { GapEdit, GapEditField } from './types'

/**
 * Applying one Content Gap Finder suggestion to a post's text. Pure and free
 * of Node imports: the post page uses it in the browser, then saves through
 * the editor's own save, so the change becomes a new version like any edit.
 */

export interface GapPostText {
  hook: string
  body: string
  firstComment: string
}

const FIELD_KEY: Record<GapEditField, keyof GapPostText> = {
  hook: 'hook',
  body: 'body',
  first_comment: 'firstComment'
}

export function fieldText(post: GapPostText, field: GapEditField): string {
  return post[FIELD_KEY[field]] ?? ''
}

/** How often `needle` occurs in `haystack`, without overlaps. */
export function occurrences(haystack: string, needle: string): number {
  if (!needle) return 0
  let n = 0
  let from = 0
  for (;;) {
    const at = haystack.indexOf(needle, from)
    if (at === -1) return n
    n++
    from = at + needle.length
  }
}

export class GapEditError extends Error {}

/**
 * The post with one edit applied. Refused when the passage it targets is no
 * longer there exactly once (the post was edited since the analysis), so an
 * edit can never land in the wrong place.
 */
export function applyGapEdit(post: GapPostText, edit: GapEdit): GapPostText {
  const key = FIELD_KEY[edit.field]
  const current = post[key] ?? ''
  if (occurrences(current, edit.target) !== 1) {
    throw new GapEditError(
      'The passage this suggestion changes is no longer in the post. Run the analysis again.'
    )
  }
  const at = current.indexOf(edit.target)
  const next =
    edit.op === 'replace'
      ? current.slice(0, at) +
        edit.text +
        current.slice(at + edit.target.length)
      : current.slice(0, at + edit.target.length) +
        joinInsert(current.slice(0, at + edit.target.length), edit.text) +
        current.slice(at + edit.target.length)
  return { ...post, [key]: next }
}

/** Text inserted after a passage starts with a space or a line break, as the text needs. */
function joinInsert(before: string, text: string): string {
  if (/^\s/.test(text) || before === '' || /\s$/.test(before)) return text
  return /^\n/.test(text) ? text : ` ${text}`
}
