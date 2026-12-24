'use server'

import { sendWeeklyResultsNow, setWeeklyResults } from '@/lib/performance/weekly-digest'
import { emailErrorText } from '@/lib/email/smtp'
import { requireUser } from '@/lib/session'
import { EMAIL_SETTINGS_PATH } from '@/lib/settings-path'
import { revalidatePath } from 'next/cache'

type Result = { success: true; message?: string } | { success: false; error: string }

/** Settings → Email's switch for the weekly results email. */
export async function saveWeeklyResults(on: boolean): Promise<Result> {
  const user = await requireUser()
  try {
    await setWeeklyResults(user.id, on === true)
    revalidatePath(EMAIL_SETTINGS_PATH)
    return { success: true }
  } catch (err) {
    console.error('Saving the weekly email setting failed:', err)
    return { success: false, error: 'The setting could not be saved. Please try again.' }
  }
}

/** Sends this week's results email to the signed-in user now, to see it. */
export async function sendWeeklyResultsNowAction(): Promise<Result> {
  const user = await requireUser()
  try {
    const outcome = await sendWeeklyResultsNow({ id: user.id, name: user.name, email: user.email })
    if (outcome === 'too_soon') return { success: false, error: 'It was just sent. Try again in a few minutes.' }
    if (outcome === 'nothing') {
      return { success: true, message: 'Nothing to report this week yet: no posts went out, did well or taught anything new.' }
    }
    revalidatePath(EMAIL_SETTINGS_PATH)
    return { success: true, message: `Sent to ${user.email}.` }
  } catch (err) {
    console.error(`Weekly results email not sent: ${emailErrorText(err)}`)
    return { success: false, error: 'The email could not be sent just now. Please try again later.' }
  }
}
