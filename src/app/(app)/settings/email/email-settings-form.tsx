'use client'

import { Button } from '@/components/button'
import { showToast } from '@/components/toast-notification'
import { SectionCard } from '@/components/ui/section-card'
import { TimeAgo } from '@/components/ui/time-ago'
import { Mail, Send } from 'lucide-react'
import { useId, useState } from 'react'
import { saveWeeklyResults, sendWeeklyResultsNowAction } from './actions'

/**
 * The weekly results email: on or off, and sent now to see what it holds.
 * It goes out on Monday morning, only when there is something to report.
 */
export function EmailSettingsForm({
  email,
  weeklyResults,
  lastSentAt
}: {
  email: string
  weeklyResults: boolean
  lastSentAt: string | null
}) {
  const toggleId = useId()
  const [on, setOn] = useState(weeklyResults)
  const [saving, setSaving] = useState(false)
  const [sending, setSending] = useState(false)

  const toggle = async (next: boolean) => {
    setOn(next)
    setSaving(true)
    const res = await saveWeeklyResults(next).catch(() => ({ success: false as const, error: 'The setting could not be saved.' }))
    setSaving(false)
    if (!res.success) {
      setOn(!next)
      showToast({ type: 'error', title: 'Not saved', message: res.error })
      return
    }
    showToast({ type: 'success', title: next ? 'Weekly email on' : 'Weekly email off' })
  }

  const sendNow = async () => {
    setSending(true)
    const res = await sendWeeklyResultsNowAction().catch(() => ({ success: false as const, error: 'The email could not be sent.' }))
    setSending(false)
    if (!res.success) showToast({ type: 'error', title: 'Not sent', message: res.error })
    else showToast({ type: 'success', title: 'Weekly results', message: res.message })
  }

  return (
    <SectionCard
      title="Weekly results email"
      icon={Mail}
      description={`Every Monday morning, how each identity's posts did, the best one against the usual, new lessons, the best time to post and how blogs did in Google search. Sent to ${email}, only when there is something to report.`}
    >
      <div className="border-border flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border px-4 py-3.5">
        <label htmlFor={toggleId} className="flex cursor-pointer items-center gap-2.5">
          <input
            id={toggleId}
            type="checkbox"
            role="switch"
            checked={on}
            disabled={saving}
            onChange={e => void toggle(e.target.checked)}
            className="accent-accent h-4 w-4 cursor-pointer"
          />
          <span className="text-foreground text-sm font-medium">Send me the weekly results email</span>
        </label>
        {lastSentAt && (
          <span className="text-muted text-xs">
            Last sent <TimeAgo value={lastSentAt} />
          </span>
        )}
        <Button size="sm" variant="secondary" loading={sending} onClick={() => void sendNow()} className="ml-auto">
          <Send aria-hidden className="h-3.5 w-3.5" />
          Send it now
        </Button>
      </div>
    </SectionCard>
  )
}
