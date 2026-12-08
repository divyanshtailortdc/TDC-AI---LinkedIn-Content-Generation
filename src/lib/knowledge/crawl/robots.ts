/**
 * robots.txt, as far as a polite crawler of one site needs it: the rules of
 * the group for every user agent ("*"), longest match wins and Allow wins a
 * tie, wildcards (*) and end anchors ($); the Crawl-delay; and the sitemaps
 * it names. The crawler sends a browser User-Agent (so sites serve the page
 * people see) and so follows the "*" group, never a group meant for a named
 * bot.
 */

export interface RobotsRules {
  allow: string[]
  disallow: string[]
  /** Seconds between requests, capped at 5; null when not given. */
  crawlDelay: number | null
  sitemaps: string[]
}

export const NO_ROBOTS_RULES: RobotsRules = {
  allow: [],
  disallow: [],
  crawlDelay: null,
  sitemaps: []
}

export function parseRobots(text: string): RobotsRules {
  const rules: RobotsRules = {
    allow: [],
    disallow: [],
    crawlDelay: null,
    sitemaps: []
  }
  let agents: string[] = []
  let inRules = false
  let applies = false
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) continue
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const field = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    if (field === 'sitemap') {
      if (/^https?:\/\//i.test(value)) rules.sitemaps.push(value)
      continue
    }
    if (field === 'user-agent') {
      // A user-agent line after rules starts a new group.
      if (inRules) {
        agents = []
        inRules = false
      }
      agents.push(value.toLowerCase())
      applies = agents.includes('*')
      continue
    }
    inRules = true
    if (!applies) continue
    if (field === 'disallow') {
      if (value) rules.disallow.push(value)
    } else if (field === 'allow') {
      if (value) rules.allow.push(value)
    } else if (field === 'crawl-delay') {
      const seconds = Number(value)
      if (Number.isFinite(seconds) && seconds >= 0)
        rules.crawlDelay = Math.min(5, seconds)
    }
  }
  return rules
}

function patternLength(pattern: string): number {
  return pattern.replace(/\*/g, '').replace(/\$$/, '').length
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$')
  const body = anchored ? pattern.slice(0, -1) : pattern
  const regex = new RegExp(
    `^${body
      .split('*')
      .map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}${anchored ? '$' : ''}`
  )
  return regex.test(path)
}

/** Whether the rules let the crawler read this path (with its query string). */
export function isAllowedByRobots(
  rules: RobotsRules,
  pathWithQuery: string
): boolean {
  let best: { length: number; allow: boolean } | null = null
  const consider = (pattern: string, allow: boolean) => {
    if (!matches(pattern, pathWithQuery)) return
    const length = patternLength(pattern)
    if (!best || length > best.length || (length === best.length && allow)) {
      best = { length, allow }
    }
  }
  for (const pattern of rules.disallow) consider(pattern, false)
  for (const pattern of rules.allow) consider(pattern, true)
  return best === null ? true : (best as { allow: boolean }).allow
}
