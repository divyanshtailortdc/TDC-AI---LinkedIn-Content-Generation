import { PLATFORMS, type PlatformId } from '@/lib/platforms'
import type {
  CompetitorCoverage,
  CompetitorProfileLink,
  CompetitorSource,
  CompetitorSourceChannel
} from './types'

/**
 * Pure planning for competitor research: which public searches to run for
 * each competitor, which platform a result belongs to, and what could and
 * could not be found. Only public search results and the competitor's own
 * website are used (src/lib/research/web-search, src/lib/scraper); nothing
 * logs in, scrapes behind a login, or calls a third-party scraping service.
 */

/** The hosts a platform's public pages live on. */
export const PLATFORM_HOSTS: Record<PlatformId, readonly string[]> = {
  linkedin: ['linkedin.com'],
  x: ['x.com', 'twitter.com'],
  threads: ['threads.net', 'threads.com'],
  facebook: ['facebook.com', 'fb.com'],
  instagram: ['instagram.com'],
  youtube: ['youtube.com', 'youtu.be']
}

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname
      .toLowerCase()
      .replace(/^www\.|^m\.|^mobile\./, '')
  } catch {
    return null
  }
}

const hostMatches = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`)

/** The platform a URL belongs to, by its host; null for any other site. */
export function platformOfUrl(url: string): PlatformId | null {
  const host = hostOf(url)
  if (!host) return null
  for (const [platform, domains] of Object.entries(PLATFORM_HOSTS) as Array<
    [PlatformId, readonly string[]]
  >) {
    if (domains.some(d => hostMatches(host, d))) return platform
  }
  return null
}

/** The bare domain of a website ("acme.com"); null when it is not a web address. */
export function websiteDomain(url: string | null | undefined): string | null {
  if (!url) return null
  const host = hostOf(url)
  return host && host.includes('.') ? host : null
}

/**
 * A URL typed by the user, cleaned: https:// added when missing, http(s)
 * only, no credentials, no fragment. Throws with a message for the form.
 */
export function cleanPublicUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('Enter a link.')
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    throw new Error(`"${trimmed}" is not a valid link.`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Links must start with http:// or https://.')
  }
  if (url.username || url.password)
    throw new Error('Links cannot contain a username or password.')
  if (!url.hostname.includes('.'))
    throw new Error(`"${trimmed}" is not a public web address.`)
  url.hash = ''
  return url.toString().replace(/\/$/, '')
}

/** A profile link checked against the platform it was given for. */
export function cleanProfileLink(
  platform: PlatformId,
  raw: string
): CompetitorProfileLink {
  const url = cleanPublicUrl(raw)
  if (platformOfUrl(url) !== platform) {
    throw new Error(`That link is not a ${PLATFORMS[platform].name} address.`)
  }
  return { platform, url }
}

const IGNORED_SEGMENTS = new Set([
  'company',
  'in',
  'showcase',
  'school',
  'pages',
  'people',
  'profile.php',
  'c',
  'channel',
  'user',
  'channels'
])

/**
 * The account's handle or page name from a profile URL ("acme-inc" from
 * linkedin.com/company/acme-inc/posts); null when the URL names none, such as
 * a YouTube channel id.
 */
export function profileHandle(link: CompetitorProfileLink): string | null {
  let segments: string[]
  try {
    segments = new URL(link.url).pathname
      .split('/')
      .map(s => decodeURIComponent(s).trim())
      .filter(Boolean)
  } catch {
    return null
  }
  if (link.platform === 'youtube' && segments[0] === 'channel') return null
  const named = segments.find(s => !IGNORED_SEGMENTS.has(s.toLowerCase()))
  if (!named) return null
  const handle = named.replace(/^@/, '')
  return /^[\p{L}\p{N}._-]{2,100}$/u.test(handle) ? handle : null
}

export interface PlannedCompetitorSearch {
  competitorId: string
  channel: CompetitorSourceChannel
  query: string
  purpose: string
}

const quote = (s: string) => `"${s.replace(/"/g, '').trim()}"`

/**
 * The searches for one competitor: its own site's content (blog, guides,
 * case studies) and its public posts on each platform it was given for. A
 * platform without a profile link is not searched: the UI says so rather
 * than guessing which account is theirs.
 */
export function planCompetitorSearches(competitor: {
  id: string
  name: string
  websiteUrl: string | null
  profiles: CompetitorProfileLink[]
}): PlannedCompetitorSearch[] {
  const plans: PlannedCompetitorSearch[] = []
  const domain = websiteDomain(competitor.websiteUrl)
  if (domain) {
    plans.push({
      competitorId: competitor.id,
      channel: 'website',
      query: `site:${domain} (blog OR guide OR insights OR "case study" OR webinar)`,
      purpose: `Content ${competitor.name} publishes on its own site`
    })
  }
  const seen = new Set<PlatformId>()
  for (const link of competitor.profiles) {
    if (seen.has(link.platform)) continue
    seen.add(link.platform)
    const handle = profileHandle(link)
    const term = handle ?? competitor.name
    const query = (() => {
      switch (link.platform) {
        case 'linkedin':
          // Public LinkedIn post URLs carry the page's slug.
          return `site:linkedin.com/posts ${handle ? handle : quote(competitor.name)}`
        case 'x':
          return handle ? `site:x.com/${handle}` : `site:x.com ${quote(term)}`
        case 'threads':
          return `site:threads.net ${quote(`@${term}`)}`
        case 'facebook':
          return handle
            ? `site:facebook.com/${handle}`
            : `site:facebook.com ${quote(term)}`
        case 'instagram':
          return `site:instagram.com ${quote(term)}`
        case 'youtube':
          return `site:youtube.com ${quote(term)}`
      }
    })()
    plans.push({
      competitorId: competitor.id,
      channel: link.platform,
      query,
      purpose: `Public ${PLATFORMS[link.platform].name} posts by ${competitor.name}`
    })
  }
  return plans
}

/**
 * Whether a search result belongs where it was searched: a platform search
 * keeps only that platform's pages, a site search only the competitor's
 * own domain. Search engines sometimes return near matches from elsewhere.
 */
export function resultBelongs(
  url: string,
  channel: CompetitorSourceChannel,
  websiteUrl: string | null
): boolean {
  if (channel === 'web') return true
  if (channel === 'website') {
    const domain = websiteDomain(websiteUrl)
    const host = hostOf(url)
    return Boolean(domain && host && hostMatches(host, domain))
  }
  return platformOfUrl(url) === channel
}

/** What was and was not found for each competitor, platform by platform. */
export function computeCoverage(
  competitors: Array<{
    id: string
    name: string
    websiteUrl: string | null
    profiles: CompetitorProfileLink[]
  }>,
  sources: CompetitorSource[],
  websitesRead: Set<string>
): CompetitorCoverage[] {
  return competitors.map(c => {
    const own = sources.filter(s => s.competitorId === c.id)
    const platforms = [...new Set(c.profiles.map(p => p.platform))].map(
      platform => {
        const count = own.filter(s => s.channel === platform).length
        return {
          platform,
          status: count > 0 ? ('found' as const) : ('none_found' as const),
          sources: count,
          ...(count === 0
            ? {
                note: `No public ${PLATFORMS[platform].name} posts were found through search. ${PLATFORMS[platform].name} insights for this competitor are unavailable.`
              }
            : {})
        }
      }
    )
    return {
      competitorId: c.id,
      name: c.name,
      website: c.websiteUrl
        ? {
            status: websitesRead.has(c.id)
              ? ('read' as const)
              : ('unreadable' as const),
            url: c.websiteUrl
          }
        : { status: 'not_given' as const },
      platforms,
      webSources: own.filter(
        s => s.channel === 'website' || s.channel === 'web'
      ).length
    }
  })
}
