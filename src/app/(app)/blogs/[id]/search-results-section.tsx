'use client'

import { TimeAgo } from '@/components/ui/time-ago'
import { compactNumber } from '@/lib/performance/numbers'
import type { BlogSearchView } from '@/lib/search-console/types'
import Link from 'next/link'

/** "Dec 20" from "2026-12-20". */
const shortDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })

const percent = (ctr: number | null) => (ctr === null ? '–' : `${(ctr * 100).toFixed(ctr < 0.1 ? 1 : 0)}%`)
const position = (p: number | null) => (p === null ? '–' : p.toFixed(1))

/**
 * How the published blog does in Google search, from Search Console: the
 * last four weeks' impressions, clicks, click rate and average position, the
 * last week's, and the searches that showed it most.
 */
export function SearchResultsSection({ search }: { search: BlogSearchView }) {
  return (
    <section>
      <h3 className="text-foreground mb-2 text-xs font-semibold tracking-wide uppercase">In Google search</h3>
      {search.state === 'not_connected' ? (
        <p className="text-muted text-sm">
          Connect Google Search Console to see the searches that find this blog, and to plan new blogs around them.{' '}
          <Link href="/settings/integrations#search-console" className="text-brand font-medium hover:underline">
            Connect
          </Link>
        </p>
      ) : search.state === 'not_read' ? (
        <p className="text-muted text-sm">{search.reason}</p>
      ) : search.impressions === 0 ? (
        <p className="text-muted text-sm">
          Not shown in Google search between {shortDay(search.startDate)} and {shortDay(search.endDate)}. New pages
          can take a few weeks to appear.
        </p>
      ) : (
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-2">
            {(
              [
                ['Impressions', compactNumber(search.impressions)],
                ['Clicks', compactNumber(search.clicks)],
                ['Click rate', percent(search.ctr)],
                ['Average position', position(search.position)]
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="border-border rounded-lg border px-3 py-2">
                <dt className="text-muted text-[11px]">{label}</dt>
                <dd className="text-foreground text-base font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-muted text-xs">
            {shortDay(search.startDate)} to {shortDay(search.endDate)}. Last 7 days:{' '}
            {compactNumber(search.weekImpressions)} impressions, {compactNumber(search.weekClicks)}{' '}
            {search.weekClicks === 1 ? 'click' : 'clicks'}. Read <TimeAgo value={search.fetchedAt} />.
          </p>
          {search.queries.length > 0 && (
            <div>
              <h4 className="text-foreground mb-1.5 text-sm font-medium">Searches that showed it</h4>
              <ul className="divide-border border-border divide-y rounded-lg border text-sm">
                {search.queries.slice(0, 8).map(q => (
                  <li key={q.query} className="flex items-baseline justify-between gap-3 px-3 py-1.5">
                    <span className="text-foreground min-w-0 break-words">{q.query}</span>
                    <span className="text-muted shrink-0 text-xs tabular-nums">
                      {compactNumber(q.impressions)} · {q.clicks} {q.clicks === 1 ? 'click' : 'clicks'}
                      {q.position !== null && ` · #${Math.round(q.position)}`}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
