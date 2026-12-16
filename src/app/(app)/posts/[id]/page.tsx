import { NoIdentity } from '@/components/no-identity'
import { OtherIdentityNotice } from '@/components/other-identity-notice'
import { db } from '@/db'
import { accountsTable, postDraftsTable } from '@/db/schema'
import { ownedByUser } from '@/lib/ownership'
import { requireUser } from '@/lib/session'
import { and, eq } from 'drizzle-orm'
import { loadChannels } from '@/lib/channels'
import { getIdentity } from '@/lib/identity'
import { isPlatformId, PLATFORM_IDS } from '@/lib/platforms'
import { notFound } from 'next/navigation'
import { z } from 'zod'
import { loadBrandTheme } from '~/lib/ai/context'
import { brandColors, displayWebsite } from '~/lib/brand/theme'
import { LIST_PARAMS } from '../list-params'
import { PostDetailClient } from '../post-detail-client'
import { loadNextToReview, loadPostWithVersions } from '../posts-data'
import type { Metadata } from 'next'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = { title: 'Post' }

/**
 * Back for a post opened from the Schedule (?back=/schedule?month=…): the
 * schedule as it was left. Rebuilt from its month and platform only, so the
 * param can never send anyone off the app.
 */
function scheduleBack(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (value === 'schedule') return '/schedule'
  const base = 'https://app.invalid'
  let url: URL
  try {
    url = new URL(value, base)
  } catch {
    return null
  }
  if (url.origin !== base || url.pathname !== '/schedule') return null
  const params = new URLSearchParams()
  const month = url.searchParams.get('month')
  if (month && /^\d{4}-\d{2}$/.test(month)) params.set('month', month)
  const platform = url.searchParams.get('platform')
  if (isPlatformId(platform)) params.set('platform', platform)
  const query = params.toString()
  return `/schedule${query ? `?${query}` : ''}`
}

export default async function PostPage({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const identity = await getIdentity()
  if (!identity) {
    return <NoIdentity title="Post" />
  }

  const { id } = await params
  if (!z.string().uuid().safeParse(id).success) notFound()

  // The list's filters ride along (?platform=x&status=…), so "All posts"
  // goes back to the list as it was left.
  const query = new URLSearchParams()
  const search = await searchParams
  for (const key of LIST_PARAMS) {
    const value = search[key]
    if (typeof value === 'string' && value) query.set(key, value)
  }
  // Opened from the Schedule rather than the list: Back returns there.
  const backToSchedule = scheduleBack(search.back)
  const listQuery = query.toString()
  // Carried to the post's other versions and Next to review, so they keep it.
  const detailQuery = backToSchedule
    ? [listQuery, new URLSearchParams({ back: backToSchedule }).toString()]
        .filter(Boolean)
        .join('&')
    : listQuery
  // The list's platform and run, if it was narrowed to them: Next to review
  // stays within them.
  const listPlatform = PLATFORM_IDS.find(p => p === query.get('platform')) ?? null
  const listRunId = z.string().uuid().safeParse(query.get('runId')).success
    ? query.get('runId')
    : null

  // The next post awaiting review rides along, offered once this one is
  // approved or rejected.
  const [found, brand, channels, nextReviewId] = await Promise.all([
    loadPostWithVersions(identity.id, id),
    loadBrandTheme(identity.id),
    loadChannels(identity.id),
    loadNextToReview(identity.id, id, {
      platform: listPlatform,
      runId: listRunId
    })
  ])
  if (!found) {
    // One of the user's other identities' posts opens after a switch;
    // anyone else's, or one that is gone, is not found.
    const user = await requireUser()
    const [owner] = await db
      .select({ id: accountsTable.id, name: accountsTable.name })
      .from(postDraftsTable)
      .innerJoin(accountsTable, eq(accountsTable.id, postDraftsTable.accountId))
      .where(and(eq(postDraftsTable.id, id), ownedByUser(user.id)))
      .limit(1)
    if (owner && owner.id !== identity.id) {
      return <OtherIdentityNotice identity={owner} what="post" />
    }
    notFound()
  }

  return (
    // Keyed by post, so opening another version starts from its own state.
    <PostDetailClient
      key={found.post.id}
      initialPost={found.post}
      initialVersions={found.versions}
      back={
        backToSchedule
          ? { label: 'Schedule', href: backToSchedule }
          : {
              label: 'Social Media Posts',
              href: `/posts${listQuery ? `?${listQuery}` : ''}`
            }
      }
      listQuery={detailQuery}
      nextReviewId={nextReviewId}
      enabledFormats={channels.enabledFormats}
      brand={{
        hasLogo: brand.hasLogo,
        colors: brandColors(brand).map(c => c.hex),
        pattern: brand.backgroundPattern,
        footerText: brand.footerText,
        website: displayWebsite(identity.websiteUrl),
        style: brand.visualStyle
      }}
    />
  )
}
