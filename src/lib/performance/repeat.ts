import 'server-only'

import { db } from '@/db'
import { accountsTable, ideasTable, postDraftsTable, postMediaTable } from '@/db/schema'
import { loadChannels } from '@/lib/channels'
import {
  canHaveImage,
  FORMATS,
  formatOf,
  isCreatableFormat,
  resolveMediaFormat,
  supportsMediaFormat,
  type FormatId
} from '@/lib/formats'
import { createIdeaFromReference } from '@/lib/reference-post/create'
import { REFERENCE_TEXT_MAX, type ReferenceKind, type ReferencePost } from '@/lib/reference-post/types'
import { and, eq, isNotNull, sql } from 'drizzle-orm'

/**
 * "More like this" on a post that did well: an approved idea for a new post
 * built the same way ('like'), or for the same post on another platform
 * ('adapt'). The post rides along as the idea's reference, marked as the
 * author's own, so drafting knows its stories are theirs
 * (src/lib/reference-post/render.ts). The caller claims the idea for drafting.
 *
 * 'like' asks the model for the new idea (charged to the caller's spend
 * scope); 'adapt' copies the post's own idea when it has one, with no model
 * call.
 */

export const REPEAT_MODES = ['like', 'adapt'] as const
export type RepeatMode = (typeof REPEAT_MODES)[number]

/** Something the user can fix; the message says what. */
export class RepeatPostError extends Error {
  override name = 'RepeatPostError'
}

const KIND_OF: Record<ReturnType<typeof resolveMediaFormat>, ReferenceKind> = {
  text: 'post',
  image: 'photo',
  carousel: 'carousel',
  video: 'video'
}

export async function createIdeaFromOwnPost(input: {
  accountId: string
  postId: string
  mode: RepeatMode
  formats: FormatId[]
  /** Its result against the usual, when ranked (shown to the model). */
  relative?: number | null
}): Promise<{ ideaId: string; title: string }> {
  const { accountId, postId, mode } = input
  const [post] = await db
    .select({
      id: postDraftsTable.id,
      formatId: postDraftsTable.formatId,
      mediaFormat: postDraftsTable.mediaFormat,
      hook: postDraftsTable.hook,
      body: postDraftsTable.body,
      ideaId: postDraftsTable.ideaId,
      author: accountsTable.name,
      hasImage: sql<boolean>`exists (
        select 1 from ${postMediaTable}
        where ${postMediaTable.draftId} = ${postDraftsTable.id}
          and ${postMediaTable.status} = 'active'
          and ${postMediaTable.imageUrl} is not null
      )`
    })
    .from(postDraftsTable)
    .innerJoin(accountsTable, eq(accountsTable.id, postDraftsTable.accountId))
    .where(
      and(
        eq(postDraftsTable.id, postId),
        eq(postDraftsTable.accountId, accountId),
        isNotNull(postDraftsTable.postedAt)
      )
    )
    .limit(1)
  if (!post) throw new RepeatPostError('That post was not found among this identity’s published posts.')

  const source = formatOf(post.formatId)
  const sourcePlatform = FORMATS[source].platform
  const { enabledFormats } = await loadChannels(accountId)
  const formats = [...new Set(input.formats)].filter(isCreatableFormat)
  if (formats.length === 0) throw new RepeatPostError('Choose at least one platform to write the post for.')
  const off = formats.find(f => !enabledFormats.includes(f))
  if (off) throw new RepeatPostError(`Turn on ${FORMATS[off].label}s under Identity → Preferences first.`)
  if (mode === 'adapt' && formats.some(f => FORMATS[f].platform === sourcePlatform)) {
    throw new RepeatPostError(
      `It is already on ${FORMATS[source].label.replace(/ post$/i, '')}: choose another platform, or write a new post like it.`
    )
  }

  const text = [post.hook, post.body]
    .map(t => t.trim())
    .filter(Boolean)
    .join('\n\n')
    .slice(0, REFERENCE_TEXT_MAX)
  if (!text) throw new RepeatPostError('That post has no text to work from.')

  // An image where the original had one; slides where it was a carousel.
  const media = resolveMediaFormat(source, post.mediaFormat, { image: Boolean(post.hasImage) })
  const imageFormats = media === 'text' ? [] : formats.filter(canHaveImage)
  const carouselFormats =
    media === 'carousel' ? imageFormats.filter(f => supportsMediaFormat(f, 'carousel')) : []

  const reference: ReferencePost = {
    url: `/posts/${post.id}`,
    source: sourcePlatform,
    kind: KIND_OF[media],
    author: post.author,
    text,
    partial: false,
    via: 'own',
    own: { postId: post.id, mode, relative: input.relative ?? null }
  }

  if (mode === 'adapt' && post.ideaId) {
    const [idea] = await db
      .select()
      .from(ideasTable)
      .where(and(eq(ideasTable.id, post.ideaId), eq(ideasTable.accountId, accountId)))
      .limit(1)
    if (idea) {
      const [saved] = await db
        .insert(ideasTable)
        .values({
          accountId,
          runId: null,
          goalId: idea.goalId,
          goalIds: idea.goalIds,
          goalSnapshot: idea.goalSnapshot,
          offeringId: idea.offeringId,
          title: idea.title,
          hook: idea.hook,
          angle: idea.angle,
          pillar: idea.pillar,
          format: idea.format,
          thesis: idea.thesis,
          perspectiveAngle: idea.perspectiveAngle,
          whyNow: idea.whyNow,
          hookConcept: idea.hookConcept,
          coreArgument: idea.coreArgument,
          audienceTakeaway: idea.audienceTakeaway,
          supportingEvidence: idea.supportingEvidence,
          unsupportedClaims: idea.unsupportedClaims,
          sourceIds: idea.sourceIds,
          risks: idea.risks,
          skillIds: idea.skillIds,
          suggestedMedia: {
            mode: 'none',
            ...(idea.suggestedMedia?.brief ? { brief: idea.suggestedMedia.brief } : {}),
            imageFormats,
            carouselFormats
          },
          status: 'approved',
          targetFormats: formats,
          formatFit: formats,
          reference
        })
        .returning({ id: ideasTable.id, title: ideasTable.title })
      if (!saved) throw new Error('The idea could not be saved.')
      return { ideaId: saved.id, title: saved.title || idea.hook }
    }
  }

  return createIdeaFromReference({ accountId, reference, formats, imageFormats, carouselFormats })
}
