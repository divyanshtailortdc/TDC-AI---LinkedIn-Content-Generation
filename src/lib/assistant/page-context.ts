import { ASSISTANT_NAME } from './name'
import 'server-only'

import { formatOf, FORMATS } from '@/lib/formats'
import { isUuid } from '@/lib/ids'
import { getPlatform } from '@/lib/platforms'
import type { ActorContext } from '@/lib/services/context'
import { getPostDetailForActor } from '@/lib/services/posts'
import { pollRunsForIdentity } from '@/lib/services/runs'
import { problemsOf } from './content-tools'

/**
 * The page the user has open behind the chat, so "this post" or "this run"
 * means something to Kavi. The browser sends only the page's path; what it
 * shows is read here, for the chat's identity only: a post or run of another
 * identity says nothing.
 */

/** The app's sections, most specific first: the first whose path matches names the page. */
const SECTIONS: ReadonlyArray<readonly [path: string, name: string]> = [
  ['/identity/knowledge', 'Knowledge base'],
  ['/identity/skills', 'Skills'],
  ['/identity/goals', 'Goals'],
  ['/identity/learning', 'Learning'],
  ['/identity/preferences', 'Preferences'],
  ['/identity/schedule', 'Posting schedule'],
  ['/identity/runs', 'Idea runs'],
  ['/identity/voice', 'Voice'],
  ['/identity', 'Identity'],
  ['/posts/new', 'New post'],
  ['/posts', 'Posts'],
  ['/ideas', 'Ideas'],
  ['/goals', 'Goals'],
  ['/runs', 'Idea runs'],
  ['/schedule', 'Schedule'],
  ['/published', 'Published'],
  ['/blogs', 'Blogs'],
  ['/newsletters', 'Newsletters'],
  ['/brand', 'Brand'],
  ['/identities', 'Identities'],
  ['/settings', 'Settings'],
  ['/', 'Home']
]

/** Pages about one thing, by the path segment before its id. */
const ITEM_PAGES = { posts: 'post', runs: 'run', blogs: 'blog' } as const
type ItemKind = (typeof ITEM_PAGES)[keyof typeof ITEM_PAGES]

/** The query values worth naming: the filters a list page is showing. */
const NAMED_FILTERS = ['status', 'platform', 'runId'] as const

export type PageRef =
  | { kind: ItemKind; id: string }
  | { kind: 'section'; name: string; path: string; filters: string[] }

const MAX_PATH_CHARS = 500

/** The page a path names, or null for a path that is not one of the app's. */
export function parsePagePath(raw: unknown): PageRef | null {
  if (typeof raw !== 'string' || raw.length > MAX_PATH_CHARS) return null
  if (!raw.startsWith('/') || raw.startsWith('//')) return null
  let url: URL
  try {
    url = new URL(raw, 'https://app.invalid')
  } catch {
    return null
  }
  const path = url.pathname.replace(/\/+$/, '') || '/'
  const segments = path.split('/').filter(Boolean)
  if (segments.length === 2) {
    const [section, id] = segments as [string, string]
    if (Object.hasOwn(ITEM_PAGES, section) && isUuid(id))
      return { kind: ITEM_PAGES[section as keyof typeof ITEM_PAGES], id }
  }
  const found = SECTIONS.find(([prefix]) =>
    prefix === '/'
      ? path === '/'
      : path === prefix || path.startsWith(`${prefix}/`)
  )
  if (!found) return null
  const filters = NAMED_FILTERS.flatMap(key => {
    const value = url.searchParams.get(key)?.trim().slice(0, 60)
    return value ? [`${key}: ${value}`] : []
  })
  return { kind: 'section', name: found[1], path, filters }
}

/** A line of page text for the model: it cannot close the block around it. */
const quoted = (text: string, chars: number) =>
  text.replace(/\s+/g, ' ').trim().slice(0, chars).replace(/<\/?page>/gi, '')

/**
 * What the user is looking at, in a few lines for Kavi's instructions; null
 * when the page names nothing of this identity's, or cannot be read.
 */
export async function describePage(
  actor: ActorContext,
  page: PageRef | null
): Promise<string | null> {
  if (!page) return null
  try {
    switch (page.kind) {
      case 'section': {
        const filters = page.filters.length
          ? `, showing ${page.filters.join(', ')}`
          : ''
        return `The ${page.name} page (${page.path}${quoted(filters, 200)}).`
      }
      case 'post': {
        const post = await getPostDetailForActor(actor, page.id)
        if (!post) return null
        const problems = problemsOf(post.lintFindings).length
        const published = post.latestPublication
        return [
          `The page of post ${post.id}: a ${FORMATS[formatOf(post.formatId)].label} for ${getPlatform(post.platform).name}, status ${post.status}.`,
          `It opens: "${quoted(post.hook, 200)}"`,
          `The checks find ${problems} ${problems === 1 ? 'problem' : 'problems'} in it.`,
          published
            ? `Publishing: ${published.status}${published.scheduledAt ? `, for ${new Date(published.scheduledAt).toISOString()}` : ''}.`
            : 'It is not scheduled or published.'
        ].join('\n')
      }
      case 'run': {
        const { runs } = await pollRunsForIdentity(actor.accountId, [page.id])
        const run = runs[0]
        return run
          ? `The page of idea run ${run.id}, which is ${run.status}. Its ideas are found with listIdeas and its runId.`
          : null
      }
      case 'blog':
        return `The page of blog ${page.id}. ${ASSISTANT_NAME} cannot work on blogs: the user edits it on this page.`
    }
  } catch (err) {
    console.error('Kavi could not read the page the user is on:', err)
    return null
  }
}
