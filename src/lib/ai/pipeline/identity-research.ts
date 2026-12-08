import { PLATFORMS, type PlatformId } from '@/lib/formats'
import {
  canonicalProfileLink,
  platformOfLink,
  profilesAmong
} from '@/lib/profile-links'
import { isHomepage, normalizeUrlForCompare, toWebUrl } from '@/lib/urls'
import type { SetupSource } from '../skills/profile-setup/prompt'
import {
  canonicalLinkedinUrl,
  hostnameOf,
  type Entity,
  type SearchHit,
  type VerifiedLink
} from '../skills/profile-setup/research'

/**
 * The web research that runs before the AI sees an identity: find the
 * person's or company's real website and LinkedIn page, their accounts on
 * the other platforms they post on, and read a couple of pages about them.
 *
 * Which search results are theirs is the AI's call (see link-pick.ts): it
 * reads each result's address, title and snippet against the user's own
 * description, so it can tell the main site from a newsroom, a namesake from
 * the right business, and a profile from a directory listing. This only
 * checks that every link it picks was copied from a result, then reads the
 * pages.
 *
 * Search, page fetching and the AI's pick are passed in, so these checks are
 * the same in production and in tests, and nothing here touches the network.
 */

/** What the AI is given to pick from. */
export type LinkPickInput = {
  description: string
  entity: Entity
  /** Each search result once, in the order found. */
  hits: SearchHit[]
  /** False for a link the user already gave. */
  need: {
    website: boolean
    linkedin: boolean
    /** Platforms besides LinkedIn to find their own account on. */
    profiles?: PlatformId[]
  }
}

type Pick = { url: string; reason: string; confidence: 'high' | 'medium' }

/** The AI's pick; an empty url means nothing fitted, and reason says why. */
export type LinkPicks = {
  website: Pick
  /** Other plausible website candidates from the results, most similar first. */
  websiteAlternatives?: Pick[]
  linkedin: Pick
  /** Other plausible LinkedIn candidates from the results, most similar first. */
  linkedinAlternatives?: Pick[]
  /** Their account on each platform asked for, ordered most similar first per platform. */
  profiles?: Array<Pick & { platform: string }>
  background: Array<{ url: string; reason: string }>
}

export type ResearchDeps = {
  /** Web search; returns no hits, rather than throwing, when it fails. */
  search: (query: string) => Promise<SearchHit[]>
  /** With `links`, also the page's links (for their website's homepage). */
  fetchPage: (
    url: string,
    options?: { links?: boolean }
  ) => Promise<SetupSource>
  /** The AI's pick of their links from the results; null when it failed. */
  pickLinks: (input: LinkPickInput) => Promise<LinkPicks | null>
  /**
   * Whether a profile link is live (see profileCheckOf). Every link is taken
   * as live when omitted.
   */
  checkProfileUrl?: (url: string) => Promise<ProfileCheck>
  /** False when no search key is set. */
  searchConfigured: boolean
}

export type ResearchResult = {
  /** Pages found by search that were picked as being about this entity and read. */
  sources: SetupSource[]
  verified: { websiteUrl?: VerifiedLink; linkedinUrl?: VerifiedLink }
  /**
   * Their account on platforms asked for (findProfiles): linked from the
   * website research found, else picked from search results.
   */
  profiles: Partial<Record<PlatformId, VerifiedLink>>
  /** Things that could not be verified, worded for the person reading them. */
  notes: string[]
}

/**
 * What fetching a profile link showed:
 * - live: the platform served the account's own page (its name in the title);
 * - gone: the platform said there is no such account (404, a "page isn't
 *   available" page, or a redirect away from it);
 * - unconfirmed: the platform would not say. Logged out, Instagram and
 *   Threads serve the same page for every handle and Facebook an error, and
 *   any platform may answer a sign-in wall, a rate limit or a timeout.
 */
export type ProfileCheck = 'live' | 'gone' | 'unconfirmed'

/** A title naming no account: just the platform, an error or a sign-in prompt. */
const GENERIC_TITLE_PART =
  /^(?:instagram|threads|facebook|linkedin|x|twitter|youtube|error|log ?in(?: or sign up)?|sign ?in|sign ?up|join (?:now|linkedin)|welcome|)$/i

/**
 * Classifies the answer to a request for a profile link. Pure, so the rules
 * are tested without the network; `missing` is the platform's own "no such
 * account" page (looksLikeMissingProfilePage).
 */
export function profileCheckOf(response: {
  requestedUrl: string
  status: number
  /** Where redirects ended. */
  finalUrl: string
  /** The page's og:title or title, when it was HTML that was read. */
  title?: string
  missing?: boolean
}): ProfileCheck {
  const { status } = response
  if (status === 404 || status === 410 || status === 451) return 'gone'
  try {
    const from = new URL(response.requestedUrl)
    const to = new URL(response.finalUrl)
    if (/\/(?:404|not-found|unavailable)\/?$/i.test(to.pathname)) return 'gone'
    // Sent from the profile to the platform's front page: no such account.
    if (
      from.pathname !== '/' &&
      to.pathname === '/' &&
      !to.search &&
      to.hostname.replace(/^www\./, '') === from.hostname.replace(/^www\./, '')
    ) {
      return 'gone'
    }
    // Sent to a sign-in or challenge page: the platform would not say.
    if (/\/(?:login|accounts\/login|authwall|checkpoint|challenge)/i.test(to.pathname)) {
      return 'unconfirmed'
    }
  } catch {
    return 'unconfirmed'
  }
  if (status < 200 || status >= 300) return 'unconfirmed'
  if (response.missing) return 'gone'
  const title = response.title?.trim() ?? ''
  const parts = title.split(/\s+[|\-–—•·/]\s+|\s+on\s+(?=\S+$)/)
  return parts.every(part => GENERIC_TITLE_PART.test(part.trim()))
    ? 'unconfirmed'
    : 'live'
}

const MAX_BACKGROUND_PAGES = 2
const MAX_BACKGROUND_CANDIDATES = 4

const sameUrl = (a: string, b: string) =>
  normalizeUrlForCompare(a) === normalizeUrlForCompare(b)

/** Exactly the same host: www.samsung.com is neither samsung.com nor news.samsung.com. */
const sameHost = (a: string, b: string) =>
  new URL(a).hostname.toLowerCase() === new URL(b).hostname.toLowerCase()

function dedupeBy<T>(items: T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    const key = keyOf(item)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

/** A search for one platform's accounts under a name. */
const PROFILE_SEARCH: Record<PlatformId, string> = {
  linkedin: 'site:linkedin.com',
  x: '(site:x.com OR site:twitter.com)',
  threads: '(site:threads.com OR site:threads.net)',
  facebook: 'site:facebook.com',
  instagram: 'site:instagram.com',
  youtube: 'site:youtube.com'
}

/** Accounts a website links to, as verified links. */
export function profilesOnSite(
  links: readonly string[] | undefined,
  platforms: readonly PlatformId[],
  evidence: string
): Partial<Record<PlatformId, VerifiedLink>> {
  return Object.fromEntries(
    Object.entries(profilesAmong(links ?? [], platforms)).map(([platform, url]) => [
      platform,
      { url, evidence, confidence: 'high' as const }
    ])
  )
}

/** The AI's own words on a link, shortened for a note. */
const evidenceOf = (reason: string) =>
  reason.trim().slice(0, 300) || 'Picked from the search results.'

export async function researchIdentity(
  input: {
    description: string
    entity: Entity | null
    provided: { linkedinUrl?: string; websiteUrl?: string }
    /** Platforms besides LinkedIn to find their account on. */
    findProfiles?: PlatformId[]
  },
  deps: ResearchDeps
): Promise<ResearchResult> {
  const { description, entity, provided } = input
  const findProfiles = (input.findProfiles ?? []).filter(p => p !== 'linkedin')
  const result: ResearchResult = {
    sources: [],
    verified: {},
    profiles: {},
    notes: []
  }

  if (!deps.searchConfigured) {
    result.notes.push(
      'Web search is not set up (SERPER_API_KEY), so only your details and the links you gave were used.'
    )
    return result
  }
  if (!entity) {
    result.notes.push(
      'Could not tell which person or company to look up, so nothing was searched. Mention the name in your details.'
    )
    return result
  }

  if (entity.kind === 'person' && entity.name.trim().split(/\s+/).length < 2) {
    result.notes.push(
      `Only a first name (${entity.name}) was given, so nothing was searched. Add your full name or your business name.`
    )
    return result
  }

  const needWebsite = !provided.websiteUrl
  const needLinkedin = !provided.linkedinUrl
  const place = entity.location ?? ''
  const linkedinKind = entity.kind === 'company' ? 'company page' : 'profile'

  const searches = await Promise.all([
    needWebsite
      ? deps.search(
          `${entity.name} ${place} official website`.replace(/\s+/g, ' ').trim()
        )
      : Promise.resolve([] as SearchHit[]),
    needLinkedin
      ? deps.search(
          `site:linkedin.com/${entity.kind === 'company' ? 'company' : 'in'} "${entity.name}"`
        )
      : Promise.resolve([] as SearchHit[]),
    deps.search(
      `"${entity.name}" ${entity.hint ?? ''} ${place}`
        .replace(/\s+/g, ' ')
        .trim()
    ),
    ...findProfiles.map(platform =>
      deps.search(`${PROFILE_SEARCH[platform]} "${entity.name}"`)
    )
  ])
  const hits = [
    ...new Map(
      searches.flat().map(hit => [normalizeUrlForCompare(hit.url), hit])
    ).values()
  ]

  const picks =
    hits.length > 0
      ? await deps.pickLinks({
          description,
          entity,
          hits,
          need: {
            website: needWebsite,
            linkedin: needLinkedin,
            profiles: findProfiles
          }
        })
      : null
  if (hits.length > 0 && !picks) {
    result.notes.push(
      'Web research could not be completed, so only your details and the links you gave were used.'
    )
    return result
  }

  // Every link must be copied from a result; any other address the AI wrote,
  // an altered domain included, is not used. The website is a homepage: the
  // root of the chosen result's host, exactly as the result writes it
  // ("https://www.samsung.com" for "https://www.samsung.com/us/").
  const fromResults = (url: string) => hits.find(hit => sameUrl(hit.url, url))
  const missed = (pick: Pick | undefined) =>
    pick?.url.trim()
      ? ': the link picked was not among the search results'
      : pick?.reason.trim()
        ? ` (${pick.reason
            .trim()
            .replace(/[.\s]+$/, '')
            .slice(0, 200)})`
        : ''

  const checkProfile =
    deps.checkProfileUrl ?? (async (): Promise<ProfileCheck> => 'live')
  /**
   * The first candidate that is live. A link only search found must be: a
   * search result can be a deleted account, or one the AI took for theirs.
   * One their own website links to (`vouched`) is theirs by their own word,
   * so it only must not be gone. `unconfirmed` is the first link passed over
   * because the platform would not say, for a note.
   */
  const firstAccessible = async <T extends { url: string }>(
    candidates: T[],
    vouched = false
  ): Promise<{ winner: T | null; unconfirmed: T | null }> => {
    const checks = await Promise.all(
      candidates.map(async candidate => ({
        candidate,
        check: await checkProfile(candidate.url).catch(
          (): ProfileCheck => 'unconfirmed'
        )
      }))
    )
    const winner = checks.find(
      e => e.check === 'live' || (vouched && e.check === 'unconfirmed')
    )
    return {
      winner: winner?.candidate ?? null,
      unconfirmed:
        checks.find(e => e.check === 'unconfirmed')?.candidate ?? null
    }
  }
  const notConfirmedNote = (label: string, url: string) =>
    `${label}: ${url} came up in search, but ${label} does not show whether an account exists to visitors who are not signed in, so it was not filled in. Paste it if it is yours.`

  // --- LinkedIn candidates: most similar first, verified to be accessible.
  const linkedinCandidates = needLinkedin
    ? dedupeBy(
        [picks?.linkedin, ...(picks?.linkedinAlternatives ?? [])].flatMap(
          pick => {
            if (!pick?.url.trim()) return []
            const hit = fromResults(pick.url)
            const canonical = hit ? canonicalLinkedinUrl(hit.url) : null
            return canonical ? [{ url: canonical.url, pick }] : []
          }
        ),
        c => c.url
      )
    : []

  // --- Accounts on the other platforms: candidates from search results,
  // ordered most similar first per platform.
  const profileCandidatesByPlatform = findProfiles.map(platform => ({
    platform,
    candidates: dedupeBy(
      (picks?.profiles ?? []).flatMap(pick => {
        if (pick.platform !== platform || !pick.url.trim()) return []
        const hit = fromResults(pick.url)
        const profile = hit ? canonicalProfileLink(platform, hit.url) : null
        return hit && profile && platformOfLink(hit.url) === platform
          ? [{ url: profile, pick }]
          : []
      }),
      c => c.url
    )
  }))

  // --- Website candidates: most similar first, grounded in search results and
  // never a social platform's own site.
  type WebsiteCandidate = { origin: string; pageUrl?: string; pick: Pick }
  const websiteCandidates: WebsiteCandidate[] = needWebsite
    ? dedupeBy(
        [picks?.website, ...(picks?.websiteAlternatives ?? [])].flatMap(
          pick => {
            if (!pick?.url.trim()) return []
            const picked = toWebUrl(pick.url)
            // A homepage (the root, or a regional one such as /in/ for a business
            // in India) stands for the host, so a result anywhere on it grounds it.
            const hit = picked
              ? (fromResults(picked) ??
                (isHomepage(picked)
                  ? hits.find(result => sameHost(result.url, picked))
                  : undefined))
              : undefined
            if (!hit || platformOfLink(hit.url) !== null) return []
            const origin = new URL(hit.url).origin
            const pageUrl =
              sameUrl(pick.url, hit.url) &&
              new URL(hit.url).pathname !== '/' &&
              !isHomepage(hit.url)
                ? hit.url
                : undefined
            return [{ origin, pageUrl, pick }]
          }
        ),
        c => c.origin.toLowerCase()
      )
    : []

  // --- Background: other sites the AI judged to be about them. Their own
  // site is not background.
  const ownHosts = [...websiteCandidates.map(c => c.origin), provided.websiteUrl]
    .map(url => (url ? hostnameOf(toWebUrl(url) ?? url) : null))
    .filter((host): host is string => Boolean(host))
  const background = [
    ...new Map(
      (picks?.background ?? [])
        .map(pick => fromResults(pick.url))
        .filter((hit): hit is SearchHit => Boolean(hit))
        .filter(hit => !ownHosts.includes(hostnameOf(hit.url) ?? ''))
        .map(hit => [normalizeUrlForCompare(hit.url), hit])
    ).values()
  ].slice(0, MAX_BACKGROUND_CANDIDATES)

  const findAccessibleWebsite = async (): Promise<{
    url: string
    pick: Pick
    page: SetupSource
  } | null> => {
    for (const candidate of websiteCandidates) {
      const urlsToTry = candidate.pageUrl
        ? [candidate.origin, candidate.pageUrl]
        : [candidate.origin]
      for (const url of urlsToTry) {
        const page = await deps.fetchPage(url, { links: true })
        if (page.status.status === 'fetched') {
          return { url, pick: candidate.pick, page }
        }
      }
    }
    return null
  }

  const [verifiedLinkedin, searchProfileResults, verifiedWebsite, pages] =
    await Promise.all([
      firstAccessible(linkedinCandidates),
      Promise.all(
        profileCandidatesByPlatform.map(async ({ platform, candidates }) => ({
          platform,
          ...(await firstAccessible(candidates))
        }))
      ),
      findAccessibleWebsite(),
      Promise.all(background.map(hit => deps.fetchPage(hit.url)))
    ])

  if (needLinkedin) {
    if (verifiedLinkedin.winner) {
      result.verified.linkedinUrl = {
        url: verifiedLinkedin.winner.url,
        evidence: evidenceOf(verifiedLinkedin.winner.pick.reason),
        confidence: verifiedLinkedin.winner.pick.confidence
      }
    } else if (verifiedLinkedin.unconfirmed) {
      result.notes.push(
        notConfirmedNote('LinkedIn', verifiedLinkedin.unconfirmed.url)
      )
    } else if (linkedinCandidates.length > 0) {
      result.notes.push(
        `LinkedIn: no accessible ${linkedinKind} for ${entity.name} was found (the matching link could not be reached). Paste the URL if you have one.`
      )
    } else {
      result.notes.push(
        `LinkedIn: no ${linkedinKind} for ${entity.name} was found${missed(picks?.linkedin)}. Paste the URL if you have one.`
      )
    }
  }

  // Notes on accounts search found but could not confirm, unless their
  // website turns out to link one (below).
  const unconfirmedProfiles = new Map<PlatformId, string>()
  for (const { platform, winner, unconfirmed } of searchProfileResults) {
    if (winner) {
      result.profiles[platform] = {
        url: winner.url,
        evidence: evidenceOf(winner.pick.reason),
        confidence: winner.pick.confidence
      }
    } else if (unconfirmed) {
      unconfirmedProfiles.set(platform, unconfirmed.url)
    }
  }

  const website = verifiedWebsite?.url
  const websitePick = verifiedWebsite?.pick
  const websitePage = verifiedWebsite?.page ?? null

  if (website && websitePick) {
    result.verified.websiteUrl = {
      url: website,
      evidence: evidenceOf(websitePick.reason),
      confidence: websitePick.confidence
    }
    if (websitePick.confidence === 'medium') {
      result.notes.push(
        `Website: ${website} is the likeliest of several matching sites; check that it is the right one.`
      )
    }
  } else if (needWebsite) {
    if (websiteCandidates.length > 0) {
      result.notes.push(
        `Website: no accessible site for ${entity.name} was found (the matching site could not be reached). Paste it if you have one.`
      )
    } else {
      result.notes.push(
        `Website: no official site for ${entity.name} was found${missed(picks?.website)}. Paste it if you have one.`
      )
    }
  }

  // The accounts their own site links to are theirs, whatever search found,
  // provided the linked profile itself is accessible.
  if (websitePage?.platformLinks?.length && findProfiles.length > 0) {
    const siteCandidatesByPlatform = new Map<PlatformId, Array<{ url: string }>>()
    for (const link of websitePage.platformLinks) {
      const platform = platformOfLink(link)
      if (!platform || platform === 'linkedin' || !findProfiles.includes(platform))
        continue
      const profile = canonicalProfileLink(platform, link)
      if (!profile) continue
      const list = siteCandidatesByPlatform.get(platform) ?? []
      if (!list.some(item => item.url === profile)) {
        list.push({ url: profile })
        siteCandidatesByPlatform.set(platform, list)
      }
    }
    const siteProfiles = await Promise.all(
      [...siteCandidatesByPlatform.entries()].map(
        async ([platform, candidates]) => ({
          platform,
          winner: (await firstAccessible(candidates, true)).winner
        })
      )
    )
    const siteEvidence = `Linked from ${website ?? 'their website'}.`
    for (const { platform, winner } of siteProfiles) {
      if (winner) {
        result.profiles[platform] = {
          url: winner.url,
          evidence: siteEvidence,
          confidence: 'high'
        }
        unconfirmedProfiles.delete(platform)
      }
    }
  }
  for (const [platform, url] of unconfirmedProfiles) {
    result.notes.push(notConfirmedNote(PLATFORMS[platform].label, url))
  }

  // Pages that could not be read give the AI nothing to quote.
  if (websitePage?.status.status === 'fetched' && websitePage.content) {
    result.sources.push({
      ...websitePage,
      status: { ...websitePage.status, kind: 'web' }
    })
  }
  let backgroundCount = 0
  for (const page of pages) {
    if (page?.status.status === 'fetched' && page.content) {
      result.sources.push({ ...page, status: { ...page.status, kind: 'web' } })
      backgroundCount++
      if (backgroundCount >= MAX_BACKGROUND_PAGES) break
    }
  }

  return result
}
