import { normalizeUrlForCompare, stripTrackingParams } from '@/lib/urls'
import { BLOG_LIMITS } from './types'

/**
 * Sources the author chooses for a blog: reference links (pages the piece is
 * to read and cite) and websites web research is to search first. Pure and
 * client-safe: the form checks each entry as it is added with the same rules
 * the server applies.
 */

export const REFERENCE_LINKS_MAX = BLOG_LIMITS.referenceLinks
export const SOURCE_SITES_MAX = BLOG_LIMITS.sourceSites

type Checked<T extends string, V> = { ok: true } & Record<T, V> | { ok: false; error: string }

const BAD_LINK = 'Enter the full address of a page, like https://example.com/report.'
const BAD_SITE = 'Enter a website like example.com.'

/**
 * A reference link as kept: https:// added when it was typed without a
 * scheme, no #fragment, no click-tracking parameters.
 */
export function checkReferenceLink(raw: string): Checked<'url', string> {
  const value = (raw ?? '').trim()
  if (!value) return { ok: false, error: BAD_LINK }
  if (value.length > BLOG_LIMITS.url) {
    return { ok: false, error: 'That link is too long. Copy the page’s address again.' }
  }
  let url: URL
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`)
  } catch {
    return { ok: false, error: BAD_LINK }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, error: 'Only web links (https://…) can be used.' }
  }
  if (url.username || url.password) {
    return { ok: false, error: 'Links with a user name or password in them cannot be used.' }
  }
  if (!url.hostname.includes('.') || url.hostname.endsWith('.')) {
    return { ok: false, error: BAD_LINK }
  }
  url.hash = ''
  return { ok: true, url: stripTrackingParams(url.toString()) }
}

/**
 * A website as research searches it: its host, lowercase, without
 * "www.", a path or a port ("https://www.Gartner.com/en/" is gartner.com).
 */
export function checkSourceSite(raw: string): Checked<'site', string> {
  const value = (raw ?? '').trim()
  if (!value || value.length > 253) return { ok: false, error: BAD_SITE }
  let host: string
  try {
    host = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`)
      .hostname
  } catch {
    return { ok: false, error: BAD_SITE }
  }
  host = host.toLowerCase().replace(/^www\./, '')
  if (!/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z\d-]{2,}$/.test(host)) {
    return { ok: false, error: BAD_SITE }
  }
  return { ok: true, site: host }
}

/**
 * The author's reference links as kept: each checked, each page once, in
 * the order given, at most REFERENCE_LINKS_MAX. `error` names the first
 * entry that could not be used (it is left out).
 */
export function normalizeReferenceLinks(list: unknown): {
  links: string[]
  error: string | null
} {
  const links: string[] = []
  const seen = new Set<string>()
  let error: string | null = null
  for (const raw of Array.isArray(list) ? list : []) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    const checked = checkReferenceLink(raw)
    if (!checked.ok) {
      error ??= `“${shorten(raw)}”: ${checked.error}`
      continue
    }
    const key = normalizeUrlForCompare(checked.url)
    if (seen.has(key)) continue
    if (links.length >= REFERENCE_LINKS_MAX) {
      error ??= `Add at most ${REFERENCE_LINKS_MAX} reference links.`
      break
    }
    seen.add(key)
    links.push(checked.url)
  }
  return { links, error }
}

/** The websites to search, as kept: each a host, once, at most SOURCE_SITES_MAX. */
export function normalizeSourceSites(list: unknown): {
  sites: string[]
  error: string | null
} {
  const sites: string[] = []
  let error: string | null = null
  for (const raw of Array.isArray(list) ? list : []) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    const checked = checkSourceSite(raw)
    if (!checked.ok) {
      error ??= `“${shorten(raw)}”: ${checked.error}`
      continue
    }
    if (sites.includes(checked.site)) continue
    if (sites.length >= SOURCE_SITES_MAX) {
      error ??= `Add at most ${SOURCE_SITES_MAX} websites.`
      break
    }
    sites.push(checked.site)
  }
  return { sites, error }
}

/** The author's website a link is on (the site or one of its subdomains), or null. */
export function sourceSiteOf(url: string | null | undefined, sites: readonly string[]): string | null {
  if (!url || sites.length === 0) return null
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
  return sites.find(site => host === site || host.endsWith(`.${site}`)) ?? null
}

/** Whether two lists name the same links or sites, in any order. */
export function sameEntries(a: readonly string[] = [], b: readonly string[] = []): boolean {
  if (a.length !== b.length) return false
  const keys = new Set(a.map(normalizeUrlForCompare))
  return b.every(entry => keys.has(normalizeUrlForCompare(entry)))
}

const shorten = (text: string, max = 60) => {
  const value = text.trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}
