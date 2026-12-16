import type { Metadata } from 'next'
import { NoIdentity } from '@/components/no-identity'
import { db } from '@/db'
import { preferencesTable } from '@/db/schema'
import { FORMATS, isFormatId, PLATFORMS } from '@/lib/formats'
import { getIdentity } from '@/lib/identity'
import {
  listPreferences,
  loadLearningMetrics,
  loadLearningOverview
} from '@/lib/learning/store'
import { eq } from 'drizzle-orm'
import { LearningClient, type PreferenceView } from './learning-client'

export const metadata: Metadata = { title: 'Learned Preferences' }

export const dynamic = 'force-dynamic'

/**
 * What the identity's edits, rewrite requests and decisions have taught:
 * the preferences new content follows, the ones seen once, and the measures
 * of whether it works and how varied the posts are.
 */
export default async function LearningPage() {
  const identity = await getIdentity()
  if (!identity) return <NoIdentity title="Learned Preferences" />

  const [overview, rows, metrics, [prefs]] = await Promise.all([
    loadLearningOverview(identity.id),
    listPreferences(identity.id),
    loadLearningMetrics(identity.id),
    db
      .select({ formats: preferencesTable.enabledFormats })
      .from(preferencesTable)
      .where(eq(preferencesTable.accountId, identity.id))
  ])

  // Where it posts, for a preference meant for one platform; and its blogs.
  const platforms = [
    ...new Set(
      (prefs?.formats ?? ['linkedin.post']).filter(isFormatId).map(f => FORMATS[f].platform)
    )
  ].map(id => ({ id: id as string, label: PLATFORMS[id].label }))
  const places = [...platforms, { id: 'blog', label: 'Blogs & articles' }]

  const preferences: PreferenceView[] = rows
    .filter(r => r.status !== 'retired')
    .map(r => ({
      id: r.id,
      category: r.category,
      rule: r.rule,
      origin: r.origin,
      status: r.status as PreferenceView['status'],
      platforms: r.platforms ?? [],
      support: r.support,
      fromWords: r.fromWords,
      userEdited: r.userEdited,
      examples: (r.evidence?.examples ?? []).slice(0, 2).map(e => ({
        before: e.before?.slice(0, 240) ?? null,
        after: e.after?.slice(0, 240) ?? null,
        note: e.note?.slice(0, 240) ?? null
      })),
      updatedAt: r.updatedAt.toISOString()
    }))

  return (
    <LearningClient
      accountId={identity.id}
      identityName={identity.name}
      overview={{
        ...overview,
        harvestedAt: overview.harvestedAt?.toISOString() ?? null,
        distilledAt: overview.distilledAt?.toISOString() ?? null
      }}
      preferences={preferences}
      metrics={metrics}
      places={places}
    />
  )
}
