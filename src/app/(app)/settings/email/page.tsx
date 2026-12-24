import { emailPreferencesOf } from '@/lib/performance/weekly-digest'
import { requireUser } from '@/lib/session'
import type { Metadata } from 'next'
import { EmailSettingsForm } from './email-settings-form'

export const metadata: Metadata = {
  title: 'Email'
}

export const dynamic = 'force-dynamic'

export default async function EmailSettingsPage() {
  const user = await requireUser()
  const prefs = await emailPreferencesOf(user.id)
  return (
    <EmailSettingsForm
      email={user.email}
      weeklyResults={prefs.weeklyResults}
      lastSentAt={prefs.weeklyResultsSentAt?.toISOString() ?? null}
    />
  )
}
