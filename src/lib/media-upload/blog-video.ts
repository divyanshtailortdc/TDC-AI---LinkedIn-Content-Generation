import 'server-only'

import type { BlogKind } from '@/lib/blogs/types'
import {
  BLOG_VIDEO_MAX_SECONDS,
  type BlogVideoReference
} from '@/lib/blogs/video'
import { readBlogVideo } from '~/lib/ai/skills/blog-video'
import { withAiSpend } from '~/lib/ai/spend'
import { addUsage, type CallUsage } from '~/lib/ai/usage'
import { deleteStoredImages } from '~/lib/media/image-store'
import { inspectVideo, probeVideo, UnreadableMediaError } from './inspect'
import {
  downloadToTemp,
  loadUpload,
  MediaUploadError
} from './service'
import { transcribeVideo } from './transcribe'

/**
 * A blog or article from a video, step one: the video the user uploaded (or
 * shared a link to; see ./service) is read. Its frames are taken and its
 * speech transcribed at the same time, then the AI sets down what it shows
 * and says (skills/blog-video). The reference goes back to the form and
 * into the brief; the file is deleted once read, as nothing else needs it.
 * Charged to the identity's blogs.
 */
export async function readVideoForBlog(
  accountId: string,
  input: { uploadId: string; kind: BlogKind; notes: string; fileName: string },
  signal?: AbortSignal
): Promise<{ reference: BlogVideoReference; usage: CallUsage }> {
  const upload = await loadUpload(accountId, input.uploadId)
  if (upload.kind !== 'video') {
    throw new MediaUploadError(
      'That is an image. A blog is written from a video: upload an MP4 or MOV file.'
    )
  }

  const result = await withAiSpend({ source: 'blogs', accountId }, async () => {
    const download = await downloadToTemp(upload.value, signal)
    let seen
    let heard
    try {
      const info = await probeVideo(download.file, signal)
      ;[seen, heard] = await Promise.all([
        inspectVideo(download.file, signal),
        info.hasAudio
          ? transcribeVideo(
              download.file,
              {
                durationSeconds: info.durationSeconds,
                maxSeconds: BLOG_VIDEO_MAX_SECONDS
              },
              signal
            )
          : Promise.resolve({ text: '', note: 'The video has no sound.', usage: undefined })
      ])
    } catch (err) {
      if (err instanceof UnreadableMediaError) throw new MediaUploadError(err.message)
      throw err
    } finally {
      await download.remove()
    }

    const read = await readBlogVideo({
      kind: input.kind,
      fileName: input.fileName,
      durationSeconds: seen.durationSeconds,
      frames: seen.frames,
      hasAudio: seen.hasAudio,
      transcript: heard.text,
      transcriptNote: heard.note,
      notes: input.notes,
      abortSignal: signal
    })
    return { reference: read.reference, usage: addUsage(heard.usage, read.usage) }
  })

  // Read: the file is not needed again. A failed read keeps it for a retry.
  void deleteStoredImages([upload.value])
  return result
}
