'use server'

import { NotFoundError } from '@/lib/account-guard'
import { withAiSpend } from '@/lib/ai/spend'
import { requireIdentityId } from '@/lib/identity'
import { isUuid } from '@/lib/ids'
import { KNOWLEDGE_PATH, WEBSITE_KNOWLEDGE_PATH } from '@/lib/knowledge-path'
import { scopeForActor, type KnowledgeScope } from '@/lib/knowledge/scope'
import { searchKnowledgeTraced } from '@/lib/knowledge/search/search'
import {
  addWebsiteSource,
  excludeDocument,
  listSourcePages,
  listWebsiteSources,
  removeSource,
  requestDocumentRefresh,
  requestSourceRefresh,
  restoreDocument,
  updateSourceSettings,
  type PageSummary,
  type SourceSummary
} from '@/lib/knowledge/sources'
import {
  KNOWLEDGE_DOCUMENT_STATUSES,
  type KnowledgeDocumentStatus,
  type KnowledgeSourceSettings
} from '@/lib/knowledge/types'
import { requireUser } from '@/lib/session'
import { SetupInputError } from '@/lib/setup-payloads'
import { revalidatePath } from 'next/cache'
import { startKnowledgePassAfterResponse } from '~/jobs/knowledge'

/**
 * The Knowledge page's Websites view: add a site, change how it is read,
 * refresh it, take pages out of search, and try a search. Every action works
 * on the signed-in user's active identity (never an id from the client) and
 * finds sources and pages only within it.
 */

type Result<T> = ({ success: true } & T) | { success: false; error: string }

/** Runs work on the signed-in user's active identity; each action calls requireUser() first. */
async function withScope<T extends object>(
  userId: string,
  work: (scope: KnowledgeScope, userId: string) => Promise<T>
): Promise<Result<T>> {
  try {
    const accountId = await requireIdentityId()
    const scope = await scopeForActor({ userId, accountId })
    return { success: true, ...(await work(scope, userId)) }
  } catch (err) {
    if (err instanceof SetupInputError || err instanceof NotFoundError) {
      return { success: false, error: err.message }
    }
    console.error('Knowledge website action failed:', err)
    return { success: false, error: 'Something went wrong. Please try again.' }
  }
}

const revalidate = () => {
  revalidatePath(KNOWLEDGE_PATH)
  revalidatePath(WEBSITE_KNOWLEDGE_PATH)
}

const id = (value: unknown, what: string) => {
  if (typeof value !== 'string' || !isUuid(value))
    throw new SetupInputError(`Invalid ${what}`)
  return value
}

export async function listWebsites(): Promise<
  Result<{ sources: SourceSummary[] }>
> {
  const user = await requireUser()
  return withScope(user.id, async scope => ({
    sources: await listWebsiteSources(scope)
  }))
}

export async function addWebsite(input: {
  url: string
  isOwn?: boolean
  maxPages?: number
}): Promise<Result<{ source: SourceSummary | null }>> {
  const user = await requireUser()
  const result = await withScope(user.id, async (scope, userId) => {
    if (typeof input?.url !== 'string' || input.url.trim().length > 500) {
      throw new SetupInputError('Enter the address of a website')
    }
    const created = await addWebsiteSource(scope, {
      url: input.url,
      isOwn: Boolean(input.isOwn),
      settings:
        typeof input.maxPages === 'number'
          ? { maxPages: input.maxPages }
          : undefined,
      requestedBy: userId
    })
    const sources = await listWebsiteSources(scope)
    return { source: sources.find(s => s.id === created.id) ?? null }
  })
  if (result.success) {
    startKnowledgePassAfterResponse()
    revalidate()
  }
  return result
}

export async function changeWebsiteSettings(
  sourceId: string,
  patch: Partial<
    Pick<
      KnowledgeSourceSettings,
      | 'maxPages'
      | 'includePaths'
      | 'excludePaths'
      | 'refreshDays'
      | 'blogPostsKept'
    >
  > & {
    paused?: boolean
    label?: string
  }
): Promise<Result<object>> {
  const user = await requireUser()
  const result = await withScope(user.id, async scope => {
    const clean: typeof patch = {}
    if (typeof patch.maxPages === 'number') clean.maxPages = patch.maxPages
    if (typeof patch.refreshDays === 'number')
      clean.refreshDays = patch.refreshDays
    if (typeof patch.blogPostsKept === 'number')
      clean.blogPostsKept = patch.blogPostsKept
    if (Array.isArray(patch.includePaths))
      clean.includePaths = patch.includePaths.filter(p => typeof p === 'string')
    if (Array.isArray(patch.excludePaths))
      clean.excludePaths = patch.excludePaths.filter(p => typeof p === 'string')
    if (typeof patch.paused === 'boolean') clean.paused = patch.paused
    if (typeof patch.label === 'string') clean.label = patch.label
    await updateSourceSettings(scope, id(sourceId, 'website'), clean)
    return {}
  })
  if (result.success) revalidate()
  return result
}

export async function refreshWebsite(
  sourceId: string
): Promise<Result<object>> {
  const user = await requireUser()
  const result = await withScope(user.id, async (scope, userId) => {
    await requestSourceRefresh(scope, id(sourceId, 'website'), {
      userId,
      trigger: 'manual'
    })
    return {}
  })
  if (result.success) {
    startKnowledgePassAfterResponse()
    revalidate()
  }
  return result
}

export async function removeWebsite(sourceId: string): Promise<Result<object>> {
  const user = await requireUser()
  const result = await withScope(user.id, async scope => {
    await removeSource(scope, id(sourceId, 'website'))
    return {}
  })
  if (result.success) revalidate()
  return result
}

export async function listWebsitePages(
  sourceId: string,
  options: { status?: KnowledgeDocumentStatus; offset?: number } = {}
): Promise<Result<{ pages: PageSummary[]; total: number }>> {
  const user = await requireUser()
  return withScope(user.id, async scope =>
    listSourcePages(scope, id(sourceId, 'website'), {
      status:
        options.status && KNOWLEDGE_DOCUMENT_STATUSES.includes(options.status)
          ? options.status
          : undefined,
      offset:
        typeof options.offset === 'number' && options.offset > 0
          ? Math.floor(options.offset)
          : 0,
      limit: 100
    })
  )
}

export async function changePage(
  documentId: string,
  action: 'exclude' | 'restore' | 'refresh'
): Promise<Result<object>> {
  const user = await requireUser()
  const result = await withScope(user.id, async scope => {
    const docId = id(documentId, 'page')
    if (action === 'exclude') await excludeDocument(scope, docId)
    else if (action === 'restore') await restoreDocument(scope, docId)
    else if (action === 'refresh') await requestDocumentRefresh(scope, docId)
    else throw new SetupInputError('Unknown action')
    return {}
  })
  if (result.success) {
    if (action !== 'exclude') startKnowledgePassAfterResponse()
    revalidate()
  }
  return result
}

export interface TestSearchHit {
  title: string
  url: string | null
  headingPath: string | null
  pageType: string | null
  content: string
  score: number
  similarity: number | null
  changedAt: string | null
  claims: number
}

/**
 * "What would the AI find for…?": the same search ideas and blogs use, with
 * scores. Its query embedding is charged to the identity (source identity).
 */
export async function testKnowledgeSearch(
  query: string
): Promise<
  Result<{ hits: TestSearchHit[]; vector: boolean; reranked: boolean }>
> {
  const user = await requireUser()
  return withScope(user.id, async (scope, userId) => {
    const q = typeof query === 'string' ? query.trim().slice(0, 300) : ''
    if (!q) throw new SetupInputError('Type something to search for')
    const { hits, trace } = await withAiSpend(
      { source: 'identity', accountId: scope.accountId, userId },
      () =>
        searchKnowledgeTraced(scope, {
          queries: [q],
          purpose: 'agent',
          limit: 8
        })
    )
    return {
      vector: trace.vector,
      reranked: trace.reranked,
      hits: hits.map(h => ({
        title: h.title,
        url: h.url,
        headingPath: h.headingPath,
        pageType: h.pageType,
        content: h.content,
        score: h.score,
        similarity: h.similarity,
        changedAt: h.changedAt,
        claims: h.claims.length
      }))
    }
  })
}
