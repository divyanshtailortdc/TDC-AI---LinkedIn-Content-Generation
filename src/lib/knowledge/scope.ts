import 'server-only'

import { requireOwnedAccount } from '@/lib/account-guard'
import type { ActorContext } from '@/lib/services/context'

/**
 * The identity a knowledge read or write is for, and proof that it was
 * checked (docs/KNOWLEDGE_BASE_RAG.md §11.2). Every function in
 * src/lib/knowledge that touches an identity's data takes one, and its SQL
 * starts with `account_id = scope.accountId`; ids passed in as filters are
 * always combined with it, so another identity's id finds nothing.
 */
declare const scopeBrand: unique symbol
export type KnowledgeScope = {
  readonly accountId: string
  readonly [scopeBrand]: true
}

/** For server actions and the agent: the signed-in user's identity, checked. */
export async function scopeForActor(
  actor: ActorContext
): Promise<KnowledgeScope> {
  await requireOwnedAccount(actor.userId, actor.accountId)
  return { accountId: actor.accountId } as KnowledgeScope
}

/**
 * For the worker and the generation pipeline: the identity a run, crawl,
 * page or blog row belongs to. The row was read by the code asking, so it
 * is the identity's own.
 */
export function scopeForRow(row: { accountId: string }): KnowledgeScope {
  return { accountId: row.accountId } as KnowledgeScope
}
