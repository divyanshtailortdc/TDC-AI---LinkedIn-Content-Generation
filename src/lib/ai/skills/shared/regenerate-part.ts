import { FORMATS, type FormatId } from '@/lib/formats'
import type { MediaPostPart } from '@/lib/media-upload/drafts'

/**
 * What Regenerate writes again on a post written from an idea: its hook
 * alone, its body alone, or the whole post (the same parts as a post made
 * from uploaded media). A thread's hook is its first post and its body the
 * posts after it. A video script is only written again as a whole: its
 * shots carry its text.
 */
export type RegeneratePart = MediaPostPart

/** Whether a format's hook and body can be written again on their own. */
export const regeneratesByPart = (formatId: FormatId): boolean =>
  FORMATS[formatId].structure !== 'script'

/**
 * The task for writing one part again, put after the current version in a
 * regenerate prompt; null for the whole post. The model still answers in
 * the full shape, and only the part asked for is kept from it.
 */
export function regeneratePartTask(
  formatId: FormatId,
  part: RegeneratePart,
  current: { cta?: string | null }
): string | null {
  if (part === 'post') return null
  const spec = FORMATS[formatId]
  if (spec.structure === 'thread') {
    return part === 'hook'
      ? [
          'Write a new first post for this thread, and only the first post: a different opening from the current one, not the same words reworded.',
          'The posts after it stay exactly as they are, so it must lead into the second post as it stands and must not say what the later posts already say.',
          'Give the other posts back unchanged: only the new first post is used.'
        ].join(' ')
      : [
          'Write the posts after the first one again, and only those: say it differently from the current posts, not the same sentences reworded, and keep the thread\'s argument and its takeaway.',
          'The first post stays exactly as it is, so the second post must pick up from it without repeating it.',
          'Give the first post back unchanged: only the posts after it are used.'
        ].join(' ')
  }
  const hasCta = Boolean(current.cta?.trim())
  const rest = `${hasCta ? 'the call to action ' : ''}and the hashtags`
  return part === 'hook'
    ? [
        'Write a new hook for this post, and only the hook: a different opening from the current one, not the same words reworded.',
        `The body, ${rest} stay exactly as they are and follow it, so the hook must lead into the body as it stands, must not say what the body already says, and must follow every rule above for an opening${
          spec.limits.foldChars
            ? `, a complete thought within ${spec.limits.foldChars} characters`
            : ''
        }.`,
        'Give the body back unchanged: only the new hook is used.'
      ].join(' ')
    : [
        "Write a new body for this post, and only the body: the text between the hook and the call to action. Say it differently from the current body, not the same sentences reworded, and keep the post's point.",
        `The hook, ${rest} stay exactly as they are, so the body must follow from the hook without repeating it${
          hasCta
            ? ', and end on the conclusion that leads into the call to action, without making the call itself'
            : ''
        }.`,
        'Give the hook back unchanged: only the new body is used.'
      ].join(' ')
}

/** The part a reviewer's instruction is about, named as the prompt says it. */
export function partName(formatId: FormatId, part: RegeneratePart): string {
  const thread = FORMATS[formatId].structure === 'thread'
  if (part === 'hook') return thread ? 'first post' : 'hook'
  if (part === 'body') return thread ? 'posts after the first' : 'body'
  return thread ? 'thread' : 'post'
}
