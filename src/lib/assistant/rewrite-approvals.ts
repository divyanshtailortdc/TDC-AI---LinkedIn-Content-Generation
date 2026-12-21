/**
 * Rewrites the user already said yes to on a card in this turn, so Robin's
 * revisePost for them runs without asking a second time:
 *
 * - "Fix these" on the writing or rewriting card: fix the problems the
 *   checks find in that post (no instruction: the server reads the problems).
 * - "Change it" on the approve card: the change the user typed.
 *
 * Each yes covers one rewrite of one post, with what the user approved, not
 * with what Robin writes: revisePost runs with the instruction kept here.
 * Any other rewrite asks on its own card. One set per chat turn; nothing
 * here outlives the request.
 */

export interface ApprovedRewrite {
  postId: string
  /** The change the user typed; null to fix what the checks find. */
  instruction: string | null
}

export interface RewriteApprovals {
  /** The user said yes to rewriting this post on a card. */
  allow(rewrite: ApprovedRewrite): void
  /**
   * For revisePost's approval check: takes the yes for this post, if there
   * is one, for this call. True when the call needs no card.
   */
  claim(postId: string, toolCallId: string): boolean
  /** The rewrite this call runs, when it was approved on an earlier card. */
  forCall(toolCallId: string): ApprovedRewrite | undefined
}

export function rewriteApprovals(): RewriteApprovals {
  const waiting = new Map<string, ApprovedRewrite>()
  const claimed = new Map<string, ApprovedRewrite>()
  return {
    allow(rewrite) {
      waiting.set(rewrite.postId, rewrite)
    },
    claim(postId, toolCallId) {
      if (claimed.has(toolCallId)) return true
      const rewrite = waiting.get(postId)
      if (!rewrite) return false
      waiting.delete(postId)
      claimed.set(toolCallId, rewrite)
      return true
    },
    forCall(toolCallId) {
      return claimed.get(toolCallId)
    }
  }
}

/** The posts a writing or rewriting card's answer says to fix: only posts it showed. */
export function postsToFix(output: unknown): string[] {
  if (!output || typeof output !== 'object') return []
  const { fix, posts } = output as { fix?: unknown; posts?: unknown }
  if (!Array.isArray(fix) || !Array.isArray(posts)) return []
  const shown = new Set(
    posts.flatMap(p =>
      p && typeof p === 'object' && typeof (p as { postId?: unknown }).postId === 'string'
        ? [(p as { postId: string }).postId]
        : []
    )
  )
  return [...new Set(fix.filter((id): id is string => typeof id === 'string' && shown.has(id)))]
}
