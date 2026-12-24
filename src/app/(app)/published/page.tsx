import type { Metadata } from 'next'
import { NoIdentity } from '@/components/no-identity'
import { db } from '@/db'
import type { BlogSearchResult } from '@/db/schema'
import { getIdentity } from '@/lib/identity'
import { parsePage } from '@/lib/pagination'
import { parsePublishedFilters } from '@/lib/published-content'
import { loadResultsForPosts, type PostResults } from '@/lib/performance/store'
import { isPublishingConfigured } from '@/lib/publishing/config'
import { searchSummary } from '@/lib/search-console/match'
import { loadBlogSearchResults } from '@/lib/search-console/store'
import { latestPublications } from '@/lib/publishing/engine'
import { isOnPlatform } from '@/lib/publishing/status'
import { PublishedClient } from './published-client'
import { loadPublishedContent } from './published-data'

export const metadata: Metadata = { title: 'Published Content' }

export const dynamic = 'force-dynamic'

/**
 * Everything the active identity has published, social posts and blogs
 * together, filtered by content type and destination (?type=, ?destination=,
 * ?page=).
 */
export default async function PublishedPage({
  searchParams
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const identity = await getIdentity()
  if (!identity) return <NoIdentity title="Published Content" />

  const params = await searchParams
  const filters = parsePublishedFilters({
    type: params.type,
    destination: params.destination
  })
  const { items, pageInfo, counts } = await loadPublishedContent(
    db,
    identity.id,
    filters,
    parsePage(params.page),
    // Skipped when publishing is not set up, so the page does not depend on
    // its tables.
    { liveUrls: isPublishingConfigured() ? liveUrlsOf : undefined }
  )

  // Each social post's results, entered by hand or read from Buffer.
  const results = await loadResultsForPosts(
    db,
    identity.id,
    items.filter(item => item.type === 'social').map(item => item.id)
  ).catch((error): Map<string, PostResults> => {
    console.error('Could not read post results:', error)
    return new Map()
  })

  // Blogs' Google search results, when Search Console is connected.
  const blogs = items.filter(item => item.type === 'blog')
  const searchRows = await loadBlogSearchResults(
    identity.id,
    blogs.map(item => item.id)
  ).catch((error): Map<string, BlogSearchResult> => {
    console.error('Could not read blog search results:', error)
    return new Map()
  })
  const search: Record<string, string> = {}
  for (const item of blogs) {
    const row = searchRows.get(item.id)
    const line = row ? searchSummary(row, item.liveUrl) : null
    if (line) search[item.id] = line
  }

  return (
    <PublishedClient
      accountId={identity.id}
      results={Object.fromEntries(results)}
      search={search}
      identityName={identity.name}
      items={items}
      pageInfo={pageInfo}
      counts={counts}
      filters={filters}
    />
  )
}

/** Each post's live page, from its latest publication while it is out. */
async function liveUrlsOf(postIds: string[]): Promise<Map<string, string>> {
  const latest = await latestPublications(db, postIds)
  const urls = new Map<string, string>()
  for (const [postId, publication] of latest) {
    if (isOnPlatform(publication) && publication.postUrl) {
      urls.set(postId, publication.postUrl)
    }
  }
  return urls
}
