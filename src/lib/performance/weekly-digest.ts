import 'server-only'

import { randomBytes } from 'node:crypto'
import { db } from '@/db'
import {
  accountsTable,
  authUsersTable,
  blogSearchResultsTable,
  blogsTable,
  emailPreferencesTable,
  postDraftsTable,
  schedulesTable
} from '@/db/schema'
import { sendEmailWithinDailyLimit } from '@/lib/email/daily-limit'
import { emailErrorText } from '@/lib/email/smtp'
import { weeklyResultsEmail } from '@/lib/email/templates'
import { isPlatformId, PLATFORM_IDS, type PlatformId } from '@/lib/platforms'
import { appUrl } from '@/lib/publishing/config'
import { EMAIL_SETTINGS_PATH } from '@/lib/settings-path'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { rankPosts } from './analyze'
import { summarizeMetrics } from './numbers'
import { PERFORMANCE_PATH } from './path'
import { identityTimeZone, listInsightRows, loadPerformancePosts } from './store'
import { bestPostingTime, describePostingTime } from './timing'
import { identityHasNews, isWeeklySendTime, type WeeklyIdentity } from './weekly'

/**
 * The weekly results email: gathered per user on Monday morning in their
 * zone (their first identity's), sent once a week at most, only when there
 * is news (./weekly.ts, identityHasNews). Run from the hourly performance
 * pass (./pass.ts); the user turns it off in Settings → Email or with the
 * email's unsubscribe link.
 */

const DAY = 24 * 3_600_000
/** A week, less half a day, so Monday's slot drifting by hours still counts. */
const WEEK_GAP_MS = 6.5 * DAY
/** Users looked at per pass; the rest wait an hour. */
const USERS_PER_PASS = 25
/** "Send it now" from Settings, at most this often. */
const SEND_NOW_GAP_MS = 5 * 60_000

const newToken = () => randomBytes(24).toString('base64url')

/** What one identity's week held, as the email shows it. */
export async function collectIdentityWeek(
  account: { id: string; name: string },
  now = new Date()
): Promise<WeeklyIdentity> {
  const [{ posts, unmeasured }, rows, timeZone, search] = await Promise.all([
    loadPerformancePosts(db, account.id),
    listInsightRows(db, account.id),
    identityTimeZone(db, account.id),
    searchWeek(account.id)
  ])
  const weekAgo = now.getTime() - 7 * DAY

  const published = new Map<PlatformId, number>()
  for (const p of [...posts, ...unmeasured]) {
    if (p.postedAt.getTime() >= weekAgo && isPlatformId(p.platform)) {
      published.set(p.platform, (published.get(p.platform) ?? 0) + 1)
    }
  }

  let best: WeeklyIdentity['best'] = null
  const bestTimes: WeeklyIdentity['bestTimes'] = []
  for (const platform of PLATFORM_IDS) {
    const own = posts.filter(p => p.platform === platform)
    if (own.length === 0) continue
    const ranking = rankPosts(own, now)
    const byId = new Map(own.map(p => [p.id, p]))
    for (const r of ranking.ranked) {
      const post = byId.get(r.postId)!
      if (r.tier !== 'top' || post.postedAt.getTime() < now.getTime() - 14 * DAY) continue
      if (!best || r.relative > best.relative) {
        best = {
          hook: (post.hook.trim() || post.body).split('\n').find(l => l.trim())?.trim().slice(0, 140) ?? '',
          platform,
          relative: r.relative,
          numbers: summarizeMetrics(post.metrics, 3)
        }
      }
    }
    const time = bestPostingTime(own, ranking, timeZone)
    if (time) bestTimes.push({ platform, text: describePostingTime(time) })
  }

  const lessons: WeeklyIdentity['lessons'] = []
  for (const row of rows) {
    if (row.status !== 'ready' || !row.learnedAt || row.learnedAt.getTime() < weekAgo || !isPlatformId(row.platform)) continue
    const off = new Set(row.dismissed.map(d => d.id))
    for (const l of row.lessons) if (!off.has(l.id)) lessons.push({ platform: row.platform, direction: l.direction, lesson: l.lesson })
  }
  // "Do" lessons first, taking turns between platforms so each gets a say.
  lessons.sort((a, b) => (a.direction === b.direction ? 0 : a.direction === 'do' ? -1 : 1))
  const byPlatform = new Map<PlatformId, WeeklyIdentity['lessons']>()
  for (const l of lessons) byPlatform.set(l.platform, [...(byPlatform.get(l.platform) ?? []), l])
  const picked: WeeklyIdentity['lessons'] = []
  for (let i = 0; picked.length < 3 && [...byPlatform.values()].some(list => list.length > i); i++) {
    for (const list of byPlatform.values()) if (list[i] && picked.length < 3) picked.push(list[i]!)
  }

  const needResults = unmeasured.filter(
    p => p.postedAt.getTime() <= now.getTime() - 2 * DAY && p.postedAt.getTime() >= now.getTime() - 30 * DAY
  ).length

  return {
    accountId: account.id,
    name: account.name,
    published: [...published.entries()].map(([platform, count]) => ({ platform, count })),
    best,
    needResults,
    lessons: picked,
    bestTimes,
    search
  }
}

/** The identity's blogs in Google search over the last week; null without a Search Console read. */
async function searchWeek(accountId: string): Promise<WeeklyIdentity['search']> {
  const rows = await db
    .select({
      title: blogsTable.title,
      clicks: blogSearchResultsTable.weekClicks,
      impressions: blogSearchResultsTable.weekImpressions
    })
    .from(blogSearchResultsTable)
    .innerJoin(blogsTable, eq(blogsTable.id, blogSearchResultsTable.blogId))
    .where(eq(blogSearchResultsTable.accountId, accountId))
    .orderBy(desc(blogSearchResultsTable.weekClicks), desc(blogSearchResultsTable.weekImpressions))
  if (rows.length === 0) return null
  const top = rows[0]!
  return {
    clicks: rows.reduce((n, r) => n + r.clicks, 0),
    impressions: rows.reduce((n, r) => n + r.impressions, 0),
    top: { title: top.title || 'Untitled', clicks: top.clicks, impressions: top.impressions }
  }
}

/** Every identity of the user, oldest first, with its week. */
export async function collectUserWeek(userId: string, now = new Date()): Promise<WeeklyIdentity[]> {
  const accounts = await db
    .select({ id: accountsTable.id, name: accountsTable.name })
    .from(accountsTable)
    .where(eq(accountsTable.userId, userId))
    .orderBy(asc(accountsTable.createdAt))
  const weeks: WeeklyIdentity[] = []
  for (const account of accounts) weeks.push(await collectIdentityWeek(account, now))
  return weeks
}

/** The user's preferences row, made with the defaults when there is none. */
export async function emailPreferencesOf(userId: string) {
  await db
    .insert(emailPreferencesTable)
    .values({ userId, unsubscribeToken: newToken() })
    .onConflictDoNothing({ target: emailPreferencesTable.userId })
  const [row] = await db.select().from(emailPreferencesTable).where(eq(emailPreferencesTable.userId, userId)).limit(1)
  return row!
}

/** Sends the weekly email to one user now. 'nothing': no identity had news. */
async function sendWeek(
  user: { id: string; name: string; email: string },
  unsubscribeToken: string,
  now: Date
): Promise<'sent' | 'nothing'> {
  const identities = await collectUserWeek(user.id, now)
  if (!identities.some(identityHasNews)) return 'nothing'
  const base = appUrl().replace(/\/$/, '')
  const unsubscribeUrl = `${base}/api/email/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`
  const email = weeklyResultsEmail({
    userName: user.name,
    identities,
    performanceUrl: `${base}${PERFORMANCE_PATH}`,
    settingsUrl: `${base}${EMAIL_SETTINGS_PATH}`,
    unsubscribeUrl
  })
  await sendEmailWithinDailyLimit({
    to: user.email,
    ...email,
    headers: {
      'List-Unsubscribe': `<${unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
    }
  })
  await db
    .update(emailPreferencesTable)
    .set({ weeklyResultsSentAt: now, updatedAt: now })
    .where(eq(emailPreferencesTable.userId, user.id))
  return 'sent'
}

/**
 * One pass: users with the email on, not sent to in the last week, who
 * posted in the last month, and for whom it is Monday morning or later
 * that day. Each is claimed before sending, so two processes never both
 * send.
 */
export async function runWeeklyDigestPass(now = new Date()): Promise<{ sent: number; nothing: number; failed: number }> {
  const weekBefore = new Date(now.getTime() - WEEK_GAP_MS).toISOString()
  const monthBefore = new Date(now.getTime() - 30 * DAY).toISOString()
  const candidates = await db
    .select({
      id: authUsersTable.id,
      name: authUsersTable.name,
      email: authUsersTable.email,
      zone: sql<string | null>`(
        select ${schedulesTable.timezone} from ${schedulesTable}
        join ${accountsTable} on ${accountsTable.id} = ${schedulesTable.accountId}
        where ${accountsTable.userId} = ${authUsersTable.id}
        order by ${accountsTable.createdAt} asc limit 1
      )`
    })
    .from(authUsersTable)
    .leftJoin(emailPreferencesTable, eq(emailPreferencesTable.userId, authUsersTable.id))
    .where(
      and(
        sql`coalesce(${authUsersTable.banned}, false) = false`,
        sql`(${emailPreferencesTable.userId} is null or (${emailPreferencesTable.weeklyResults}
          and (${emailPreferencesTable.weeklyResultsCheckedAt} is null
            or ${emailPreferencesTable.weeklyResultsCheckedAt} < ${weekBefore}::timestamptz)))`,
        sql`exists (
          select 1 from ${postDraftsTable}
          join ${accountsTable} on ${accountsTable.id} = ${postDraftsTable.accountId}
          where ${accountsTable.userId} = ${authUsersTable.id}
            and ${postDraftsTable.postedAt} >= ${monthBefore}::timestamptz
        )`
      )
    )
    .limit(USERS_PER_PASS * 4)

  const tally = { sent: 0, nothing: 0, failed: 0 }
  let handled = 0
  for (const user of candidates) {
    if (handled >= USERS_PER_PASS) break
    if (!isWeeklySendTime(now, user.zone ?? 'UTC')) continue
    handled++
    // Claim this week's email; another process, or a turned-off setting, wins.
    const [claim] = await db
      .insert(emailPreferencesTable)
      .values({ userId: user.id, unsubscribeToken: newToken(), weeklyResultsCheckedAt: now })
      .onConflictDoUpdate({
        target: emailPreferencesTable.userId,
        set: { weeklyResultsCheckedAt: now, updatedAt: now },
        setWhere: sql`${emailPreferencesTable.weeklyResults} and (${emailPreferencesTable.weeklyResultsCheckedAt} is null
          or ${emailPreferencesTable.weeklyResultsCheckedAt} < ${weekBefore}::timestamptz)`
      })
      .returning({ token: emailPreferencesTable.unsubscribeToken })
    if (!claim) continue
    try {
      tally[await sendWeek(user, claim.token, now)]++
    } catch (err) {
      tally.failed++
      console.error(`Weekly results email not sent: ${emailErrorText(err)}`)
      // Try again next hour.
      await db
        .update(emailPreferencesTable)
        .set({ weeklyResultsCheckedAt: null })
        .where(eq(emailPreferencesTable.userId, user.id))
    }
  }
  return tally
}

/** "Send it now" from Settings → Email: whatever the day, at most every few minutes. */
export async function sendWeeklyResultsNow(
  user: { id: string; name: string; email: string },
  now = new Date()
): Promise<'sent' | 'nothing' | 'too_soon'> {
  const prefs = await emailPreferencesOf(user.id)
  if (prefs.weeklyResultsSentAt && now.getTime() - prefs.weeklyResultsSentAt.getTime() < SEND_NOW_GAP_MS) {
    return 'too_soon'
  }
  return sendWeek(user, prefs.unsubscribeToken, now)
}

/** Turns the weekly email off for whoever holds this link's token. False when no one does. */
export async function unsubscribeWeekly(token: string): Promise<boolean> {
  if (!token || token.length > 100) return false
  const rows = await db
    .update(emailPreferencesTable)
    .set({ weeklyResults: false, updatedAt: new Date() })
    .where(eq(emailPreferencesTable.unsubscribeToken, token))
    .returning({ userId: emailPreferencesTable.userId })
  return rows.length > 0
}

/** Settings → Email's switch. */
export async function setWeeklyResults(userId: string, on: boolean): Promise<void> {
  await emailPreferencesOf(userId)
  await db
    .update(emailPreferencesTable)
    .set({ weeklyResults: on, updatedAt: new Date() })
    .where(eq(emailPreferencesTable.userId, userId))
}
