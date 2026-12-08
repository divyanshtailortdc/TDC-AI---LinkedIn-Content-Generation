import type { PublishingPlatformId } from './platform'

/**
 * Which connected social account an identity publishes to on a network,
 * chosen without asking only when the choice is unambiguous. Provider
 * independent: each provider turns its own channel list into candidates
 * (./postiz/connection.ts does Postiz's); nothing here talks to a service or
 * the database. Pure, so it can be tested and run while rendering.
 *
 * In order:
 *  1. The account the identity published to before (its saved mapping),
 *     when it is back: a reconnect restores it.
 *  2. The account whose handle is the one in the identity's profile link
 *     for that network. On LinkedIn the link also says whether it is a
 *     person (/in/) or a page (/company/), and only that kind is considered.
 *  3. The one account just added (the user connected it from this identity).
 *  4. The only account there is, unless its handle is known and differs
 *     from the identity's profile link.
 * Otherwise several candidates mean the user picks (an account dialog), and
 * none means there is nothing to publish to yet.
 *
 * Never considered: accounts the user excluded for this identity, accounts
 * another identity of theirs publishes to, and accounts that cannot post.
 */

export type MatchCandidate = {
  id: string
  platform: PublishingPlatformId
  /** A person or a page, where the network has both (LinkedIn). */
  kind: 'personal' | 'page' | null
  name: string
  /** The account's handle on the network, when known. */
  handle: string | null
  /** It can post now (not disabled, locked or disconnected at the network). */
  usable: boolean
}

export type MatchContext = {
  platform: PublishingPlatformId
  /** The identity's profile link on this network, if it has one. */
  profileLink: string | null
  /** The account the identity published to on this network before, if any. */
  previousId: string | null
  /** Accounts the user marked as not this identity's. */
  excluded: ReadonlySet<string>
  /** Accounts another identity of the same user publishes to. */
  takenByOtherIdentity: ReadonlySet<string>
  /** Accounts that appeared in this connect (new since the last sync). */
  justAdded?: ReadonlySet<string>
}

export type MatchResult =
  | { outcome: 'matched'; id: string; reason: 'previous' | 'profile' | 'new' | 'only' }
  | { outcome: 'ambiguous'; candidateIds: string[] }
  | { outcome: 'none' }

const normalizeHandle = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/\/+$/, '')

/** What an identity's profile link says: its handle, and on LinkedIn a person or a page. */
export function profileLinkFacts(
  link: string | null
): { handle: string | null; kind: 'personal' | 'page' | null } {
  if (!link) return { handle: null, kind: null }
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`)
  } catch {
    return { handle: null, kind: null }
  }
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const host = url.hostname.toLowerCase()
  let kind: 'personal' | 'page' | null = null
  let handle: string | null = null
  if (host.endsWith('linkedin.com')) {
    if (parts[0] === 'in') kind = 'personal'
    else if (parts[0] === 'company' || parts[0] === 'showcase' || parts[0] === 'school') kind = 'page'
    handle = parts[1] ?? null
  } else if (host.endsWith('youtube.com') && parts[0] && !parts[0].startsWith('@')) {
    // youtube.com/c/name, /channel/id, /user/name
    handle = parts[1] ?? parts[0]
  } else {
    // x.com/name, instagram.com/name, threads.net/@name, facebook.com/name
    handle = parts[0] ?? null
  }
  return { handle: handle ? normalizeHandle(handle) : null, kind }
}

export function matchChannel(candidates: readonly MatchCandidate[], ctx: MatchContext): MatchResult {
  const eligible = candidates.filter(
    c =>
      c.platform === ctx.platform &&
      c.usable &&
      !ctx.excluded.has(c.id) &&
      !ctx.takenByOtherIdentity.has(c.id)
  )
  if (eligible.length === 0) return { outcome: 'none' }

  // 1. The saved mapping, restored.
  if (ctx.previousId && eligible.some(c => c.id === ctx.previousId)) {
    return { outcome: 'matched', id: ctx.previousId, reason: 'previous' }
  }

  const link = profileLinkFacts(ctx.profileLink)
  // A personal profile link never picks a page, nor a page link a person.
  const ofKind = link.kind ? eligible.filter(c => c.kind === null || c.kind === link.kind) : eligible
  if (ofKind.length === 0) return { outcome: 'ambiguous', candidateIds: eligible.map(c => c.id) }

  // 2. The handle in the identity's profile link.
  if (link.handle) {
    const same = ofKind.filter(c => c.handle && normalizeHandle(c.handle) === link.handle)
    if (same.length === 1) return { outcome: 'matched', id: same[0]!.id, reason: 'profile' }
    if (same.length > 1) return { outcome: 'ambiguous', candidateIds: same.map(c => c.id) }
  }
  // An account whose handle is known and is not the identity's is not chosen by itself.
  const plausible = ofKind.filter(
    c => !(link.handle && c.handle && normalizeHandle(c.handle) !== link.handle)
  )

  // 3. The one account the user just connected from this identity.
  const added = plausible.filter(c => ctx.justAdded?.has(c.id))
  if (added.length === 1) return { outcome: 'matched', id: added[0]!.id, reason: 'new' }

  // 4. The only one there is.
  if (plausible.length === 1 && ofKind.length === 1) {
    return { outcome: 'matched', id: plausible[0]!.id, reason: 'only' }
  }
  return { outcome: 'ambiguous', candidateIds: ofKind.map(c => c.id) }
}
