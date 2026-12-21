import { z } from 'zod'
import { MAX_BATCH_POSTS, MAX_CHANGE_CHARS } from './tool-registry'

/**
 * What the user chose on a batch card (approvePosts, publishPosts) besides
 * Approve: posts left out, and changes asked for. The card sends them as the
 * approval's reason; the server reads them back when the approved call runs.
 *
 * The signed input is the most that can run: these choices only take posts
 * out of it, so the browser can never add a post the user was not shown.
 * Shared by the server and the chat panel; no server code here.
 */

const PREFIX = 'choices:'

const uuid = z.string().uuid()

const choicesSchema = z.object({
  skip: z.array(uuid).max(MAX_BATCH_POSTS).default([]),
  change: z
    .array(
      z.object({
        postId: uuid,
        request: z.string().trim().min(1).max(MAX_CHANGE_CHARS)
      })
    )
    .max(MAX_BATCH_POSTS)
    .default([])
})

export type ApprovalChoices = z.output<typeof choicesSchema>

export const NO_CHOICES: ApprovalChoices = { skip: [], change: [] }

/** The approval's reason for these choices; none when every post goes ahead as shown. */
export function encodeApprovalChoices(
  choices: ApprovalChoices
): string | undefined {
  if (choices.skip.length === 0 && choices.change.length === 0) return undefined
  return `${PREFIX}${JSON.stringify(choices)}`
}

/**
 * The choices an approved call carries. No reason: every post goes ahead.
 * A reason that is not choices this card wrote is refused (null), so a
 * garbled answer runs nothing rather than everything.
 */
export function decodeApprovalChoices(
  reason: string | undefined
): ApprovalChoices | null {
  if (reason === undefined || reason.trim() === '') return NO_CHOICES
  if (!reason.startsWith(PREFIX)) return null
  try {
    const parsed = choicesSchema.safeParse(
      JSON.parse(reason.slice(PREFIX.length))
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * Which of the signed posts run: every one the user neither left out nor
 * asked to change. Choices about posts the card did not hold are ignored.
 */
export function choosePosts(
  postIds: readonly string[],
  choices: ApprovalChoices
): {
  run: string[]
  skipped: string[]
  changes: Array<{ postId: string; request: string }>
} {
  const signed = new Set(postIds)
  const changes = choices.change.filter(c => signed.has(c.postId))
  const changed = new Set(changes.map(c => c.postId))
  const skipped = postIds.filter(
    id => choices.skip.includes(id) && !changed.has(id)
  )
  return {
    run: postIds.filter(id => !changed.has(id) && !skipped.includes(id)),
    skipped,
    changes
  }
}
