'use server'

import { requireIdentityId } from '@/lib/identity'
import { chooseSearchConsoleSite, disconnectSearchConsole } from '@/lib/search-console/store'
import { syncSearchConsole } from '@/lib/search-console/sync'
import { requireUser } from '@/lib/session'
import { INTEGRATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import { revalidatePath } from 'next/cache'

type Result = { success: true; message?: string } | { success: false; error: string }

const refresh = () => {
  revalidatePath(INTEGRATIONS_SETTINGS_PATH)
  revalidatePath('/performance')
  revalidatePath('/blogs')
}

/** The property the active identity's blogs are on, then a fresh read from it. */
export async function chooseSearchConsoleSiteAction(siteUrl: string): Promise<Result> {
  await requireUser()
  const accountId = await requireIdentityId()
  if (typeof siteUrl !== 'string' || !(await chooseSearchConsoleSite(accountId, siteUrl))) {
    return { success: false, error: 'That property is not one this Google account can read.' }
  }
  const outcome = await syncSearchConsole(accountId)
  refresh()
  return outcome.ok
    ? { success: true, message: `${outcome.found} of ${outcome.blogs} published blogs found in Google search.` }
    : { success: false, error: outcome.message }
}

/** Reads the active identity's blog results from Search Console now. */
export async function fetchSearchConsoleNow(): Promise<Result> {
  await requireUser()
  const accountId = await requireIdentityId()
  const outcome = await syncSearchConsole(accountId)
  refresh()
  return outcome.ok
    ? { success: true, message: `${outcome.found} of ${outcome.blogs} published blogs found in Google search.` }
    : { success: false, error: outcome.message }
}

export async function disconnectSearchConsoleAction(): Promise<Result> {
  await requireUser()
  const accountId = await requireIdentityId()
  await disconnectSearchConsole(accountId)
  refresh()
  return { success: true }
}
