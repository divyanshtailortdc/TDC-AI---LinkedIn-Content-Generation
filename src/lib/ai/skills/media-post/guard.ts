import { FORMATS, type FormatId } from '@/lib/formats'
import { overLimitMessage } from '@/lib/formats/text'
import type { PlatformId } from '@/lib/platforms'
import { maxHashtagsOf, tidyPostText } from '@/lib/post-tidy'
import {
  postTextOf,
  VIDEO_TITLE_MAX,
  type MediaPostDraft
} from '~/lib/media-upload/drafts'
import { withoutRepeatedHook } from '../post-drafting/guard'
import type { MediaPostItem } from './schema'

/**
 * Turns the model's posts into drafts the page can show: one per platform
 * asked for, in that order, each held to its platform's rules where they can
 * be fixed without rewriting (hashtag count and form, hashtags written into
 * the text, links where they do not work, markdown, a body repeating the
 * hook, a title only where there is one). What is left over the length
 * limit, or fails the writing checks (./quality), is rewritten once.
 */

const URL = /\bhttps?:\/\/[^\s<>]+|\bwww\.[^\s<>]+/gi

/** Plain text: no markdown bold or headings, trimmed. */
export function plainText(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * With no call to action, a body ending on a question has its closing
 * question there: it is moved to the call to action, where the page and the
 * checks look for it. The posted text is the same (paragraphs either way).
 */
export function withClosingQuestion<
  T extends { body: string; cta: string }
>(post: T): T {
  if (post.cta.trim()) return post
  const paragraphs = post.body.split(/\n\s*\n/)
  const last = paragraphs[paragraphs.length - 1]?.trim() ?? ''
  if (paragraphs.length < 2 || !last.endsWith('?') || last.length > 300)
    return post
  return {
    ...post,
    body: paragraphs.slice(0, -1).join('\n\n').trim(),
    cta: last
  }
}

/** A link where links are not clickable (an Instagram caption) is taken out. */
const withoutLinks = (formatId: FormatId, text: string) =>
  FORMATS[formatId].links.inBody === 'not_clickable'
    ? text
        .replace(URL, '')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()
    : text

export function toDraft(
  platform: PlatformId,
  formatId: FormatId,
  item: MediaPostItem | undefined,
  options: { kind: 'image' | 'video'; voiceMaxHashtags: number }
): MediaPostDraft {
  const text = (value: string | undefined) =>
    withoutLinks(formatId, plainText(value ?? ''))
  const written = withoutRepeatedHook(
    withClosingQuestion(
      tidyPostText(
        {
          hook: text(item?.hook),
          body: text(item?.body),
          cta: text(item?.cta),
          hashtags: item?.hashtags ?? []
        },
        formatId,
        maxHashtagsOf(formatId, options.voiceMaxHashtags)
      )
    )
  )
  return {
    platform,
    formatId,
    hook: written.hook,
    body: written.body,
    cta: written.cta,
    hashtags: written.hashtags,
    firstComment: plainText(item?.firstComment ?? ''),
    title:
      FORMATS[formatId].structure === 'script'
        ? plainText(item?.title ?? '')
            .replace(/\s+/g, ' ')
            .slice(0, VIDEO_TITLE_MAX)
        : '',
    altText:
      options.kind === 'image'
        ? plainText(item?.altText ?? '')
            .replace(/\s+/g, ' ')
            .slice(0, 1000)
        : ''
  }
}

/** The model's post for a platform: matched by id, case and spaces ignored. */
export function itemFor(
  items: readonly MediaPostItem[],
  platform: PlatformId
): MediaPostItem | undefined {
  return items.find(item => item.platform.trim().toLowerCase() === platform)
}

/** The drafts still over their platform's length, to shorten. */
export const overLimit = (drafts: readonly MediaPostDraft[]) =>
  drafts.filter(
    draft => overLimitMessage(draft.formatId, postTextOf(draft)) !== null
  )
