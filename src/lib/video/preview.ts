import 'server-only'

import { db } from '@/db'
import { postDraftsTable, postVideosTable } from '@/db/schema'
import { and, desc, eq, isNotNull } from 'drizzle-orm'
import { viewableImageUrl } from '~/lib/media/image-store'

/**
 * A link to play a post's newest ready video, whichever way it was made
 * (uploaded, edited from the user's files, or recorded), for its card on the
 * Posts list. Read-only: unlike the post page's video routes, it never
 * starts or advances a recording or a render. Null when the post is not this
 * identity's or has no ready video.
 */
export async function loadVideoPreviewUrl(
  accountId: string,
  draftId: string
): Promise<string | null> {
  const [video] = await db
    .select({ videoUrl: postVideosTable.videoUrl })
    .from(postVideosTable)
    .innerJoin(postDraftsTable, eq(postDraftsTable.id, postVideosTable.draftId))
    .where(
      and(
        eq(postVideosTable.draftId, draftId),
        eq(postDraftsTable.accountId, accountId),
        eq(postVideosTable.status, 'ready'),
        isNotNull(postVideosTable.videoUrl)
      )
    )
    .orderBy(desc(postVideosTable.version))
    .limit(1)
  return video?.videoUrl ? viewableImageUrl(video.videoUrl) : null
}
