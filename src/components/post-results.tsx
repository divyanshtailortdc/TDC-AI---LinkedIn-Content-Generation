'use client'

import { Button } from '@/components/button'
import { markDataChanged } from '@/components/refresh-on-back'
import { showToast } from '@/components/toast-notification'
import { FIELD_CLASS } from '@/components/ui/field'
import { savePostResults } from '@/app/(app)/performance/actions'
import { cn } from '@/lib/cn'
import {
  compactNumber,
  MANUAL_METRIC_FIELDS,
  METRIC_LABELS,
  type ManualMetricField,
  type MetricValues
} from '@/lib/performance/numbers'
import type { PostResults } from '@/lib/performance/store'
import { useRouter } from 'next/navigation'
import { useId, useState } from 'react'

/**
 * A published post's results: a one-line summary ("1.2k impressions · 48
 * reactions · 6 comments", and where they came from), and the form to type
 * them in. Shared by Published Content and Performance.
 */

/** The numbers worth a glance, in this order, at most four. */
const SUMMARY_FIELDS: Array<keyof MetricValues> = [
  'impressions',
  'reach',
  'views',
  'reactions',
  'comments',
  'shares',
  'saves',
  'reposts'
]

export function resultsSummary(values: MetricValues, max = 4): string {
  const parts: string[] = []
  for (const field of SUMMARY_FIELDS) {
    const v = values[field]
    if (v === null) continue
    // An audience count once is enough: impressions, else reach, else views.
    if ((field === 'reach' && values.impressions !== null) || (field === 'views' && (values.impressions !== null || values.reach !== null))) continue
    const label = METRIC_LABELS[field].toLowerCase()
    // A non-breaking space keeps "21 comments" on one line.
    parts.push(`${compactNumber(v)}\u00a0${v === 1 ? label.replace(/s$/, '') : label}`)
    if (parts.length >= max) break
  }
  return parts.join(' · ')
}

export function ResultsLine({ results, className }: { results: PostResults; className?: string }) {
  const summary = resultsSummary(results.values)
  if (!summary) return null
  return (
    <span className={cn('text-muted text-xs', className)}>
      {summary}
      <span className="text-muted/80"> · {results.source === 'automatic' ? 'from Buffer' : 'entered by you'}</span>
    </span>
  )
}

const toText = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n))

export function PostResultsForm({
  accountId,
  postId,
  results,
  onDone
}: {
  accountId: string
  postId: string
  results: PostResults | null
  onDone?: () => void
}) {
  const router = useRouter()
  const id = useId()
  // Hand-entered numbers when there are some, else Buffer's, to start from.
  const start = results?.manual ?? results?.values ?? null
  const [values, setValues] = useState<Record<ManualMetricField, string>>(
    () =>
      Object.fromEntries(MANUAL_METRIC_FIELDS.map(f => [f, toText(start?.[f])])) as Record<
        ManualMetricField,
        string
      >
  )
  const [saving, setSaving] = useState(false)

  const submit = async (clear = false) => {
    setSaving(true)
    const res = await savePostResults(
      accountId,
      postId,
      clear ? {} : values
    )
    setSaving(false)
    if (!res.success) {
      showToast({ type: 'error', title: 'Could not save the results', message: res.error })
      return
    }
    showToast({
      type: 'success',
      title: res.cleared ? 'Results removed' : 'Results saved',
      message: res.cleared ? undefined : 'Performance learns from them within a minute.'
    })
    markDataChanged()
    router.refresh()
    onDone?.()
  }

  return (
    <form
      className="space-y-3"
      onSubmit={event => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {MANUAL_METRIC_FIELDS.map(field => (
          <label key={field} htmlFor={`${id}-${field}`} className="min-w-0">
            <span className="text-muted mb-1 block text-[11px] font-semibold tracking-wide uppercase">
              {METRIC_LABELS[field]}
            </span>
            <input
              id={`${id}-${field}`}
              inputMode="numeric"
              autoComplete="off"
              placeholder="—"
              value={values[field]}
              onChange={e => setValues(v => ({ ...v, [field]: e.target.value }))}
              className={cn(FIELD_CLASS, 'h-9 py-1')}
            />
          </label>
        ))}
      </div>
      {results?.source === 'automatic' && (
        <p className="text-muted text-xs">
          These numbers come from Buffer and are read again every day. Numbers you type in are used only while Buffer has none.
        </p>
      )}
      {results?.automaticError && (
        <p className="text-muted text-xs">{results.automaticError}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" loading={saving}>
          Save results
        </Button>
        {results?.manual && (
          <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => void submit(true)}>
            Remove what I entered
          </Button>
        )}
        {onDone && (
          <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={onDone}>
            Cancel
          </Button>
        )}
        <span className="text-muted text-xs">Leave a box empty if you do not know it. 1,200 and 1.2k both work.</span>
      </div>
    </form>
  )
}
