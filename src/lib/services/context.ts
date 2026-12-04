import 'server-only'

/**
 * Verified identity-scoped actor passed into domain services by Server Actions,
 * API routes, and AI Agent tools. Always constructed server-side from session
 * authentication and ownership checks; never accepted from LLM input.
 */
export interface ActorContext {
  userId: string
  accountId: string
}

/** Optional callback for scheduling background work (e.g., Next.js `after()`). */
export type BackgroundScheduler = (work: () => Promise<unknown>) => void
