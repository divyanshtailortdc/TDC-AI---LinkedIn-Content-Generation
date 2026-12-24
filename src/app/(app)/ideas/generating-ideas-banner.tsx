'use client'

import { markDataChanged } from '@/components/refresh-on-back'
import { TimeAgo } from '@/components/ui/time-ago'
import { runPlatformsLabel } from '@/lib/formats'
import { ACTIVE_RUN_STATUSES } from '@/lib/run-status'
import { ArrowRight, Loader2 } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { pollRunProgress } from '../runs/actions'
import { announceRunEnd, forgetRun } from './background-generation'

const POLL_INTERVAL_MS = 5000

/** A run of the identity still making ideas, as the Ideas page lists it. */
export type ActiveRun = {
  id: string
  createdAt: Date | string
  channel: string | null
  /** The platforms ticked for it; null for a run that goes by `channel`. */
  channels?: string[] | null
}

/**
 * The runs still generating ideas for the identity. A run carries on on the
 * server whatever page the reviewer is on, so the Ideas page, opened again,
 * shows it still under way rather than as if it had stopped. Once one ends,
 * the page reloads its ideas and a toast says how it went.
 */
export function GeneratingIdeasBanner({ runs }: { runs: ActiveRun[] }) {
  const router = useRouter()
  const [ended, setEnded] = useState<string[]>([])
  const shown = runs.filter(run => !ended.includes(run.id))
  const key = shown.map(run => run.id).join(',')

  useEffect(() => {
    if (!key) return
    const ids = key.split(',')
    let stopped = false
    let busy = false
    const interval = setInterval(async () => {
      if (busy) return
      busy = true
      try {
        const results = await Promise.all(
          ids.map(async id => ({
            id,
            res: await pollRunProgress(id, false).catch(() => null)
          }))
        )
        if (stopped) return
        const done: string[] = []
        for (const { id, res } of results) {
          if (!res) continue
          if (!res.success) {
            if (res.error === 'Run not found') done.push(id)
            continue
          }
          if (ACTIVE_RUN_STATUSES.includes(res.run.status)) continue
          done.push(id)
          announceRunEnd(res.run)
        }
        if (done.length === 0) return
        for (const id of done) forgetRun(id)
        setEnded(prev => [...prev, ...done])
        markDataChanged()
        router.refresh()
      } finally {
        busy = false
      }
    }, POLL_INTERVAL_MS)
    return () => {
      stopped = true
      clearInterval(interval)
    }
  }, [key, router])

  if (shown.length === 0) return null
  return (
    <div className="space-y-2">
      {shown.map(run => (
        <div
          key={run.id}
          role="status"
          aria-live="polite"
          className="border-accent/30 bg-accent/5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-4 py-3"
        >
          <Loader2 className="text-accent h-4 w-4 shrink-0 animate-spin" />
          <div className="min-w-0 flex-1">
            <p className="text-foreground text-[13px] font-semibold">
              Generating ideas
              {runPlatformsLabel(run) ? ` for ${runPlatformsLabel(run)}` : ''}…
              <TimeAgo
                value={run.createdAt}
                prefix="started"
                className="text-muted ml-1.5 text-[11px] font-normal"
              />
            </p>
            <p className="text-muted text-[11px]">
              It keeps running if you leave this page; the new ideas show up here
              when it is done.
            </p>
          </div>
          <Link
            href={`/runs/${run.id}`}
            className="text-accent inline-flex items-center gap-1 text-[12px] font-semibold hover:underline"
          >
            View progress
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      ))}
    </div>
  )
}
