import { parseAccountType, type AccountType } from '@/lib/identity-profile'
import { isPlatformId, PLATFORMS, type PlatformId } from '@/lib/platforms'
import { SHARED_SKILLS } from './library'

/**
 * Skills: expertise the generation engine adds to a prompt when it fits the
 * identity and the piece being written. Not to be confused with
 * src/lib/ai/skills, where each "skill" is one model call (ideation, drafting,
 * a blog plan); these are the guidance documents those calls read.
 *
 * Modelled on the Robin assistant's skills in potential-adventure (a name, a
 * one-line description and markdown instructions; shipped skills plus a
 * user's own; a per-owner off switch; a size cap on what is injected), with
 * one difference. Robin's model decides which skills to load through a tool
 * call. Here every generation call is a single request with no tools, so
 * skills are picked in code from what each call already knows: who posts
 * (a brand or a person), their industry, their readers, the platform and the
 * kind of content. Picking costs no model call; a matched skill costs only
 * its own words in the prompt, and a prompt with none is unchanged.
 *
 * Two kinds:
 * - shared skills (./library): written once, shipped with the app, matched to
 *   an identity by its industry, audience or type. An identity can switch
 *   one off (preferences.disabled_skills).
 * - identity skills: an identity's own rules, saved with its preferences
 *   (preferences.identity_skills), limited to the platforms and kinds of
 *   content it picks.
 *
 * Pure: imported by server code, tests and the browser.
 */

export { SHARED_SKILLS }

/** The kinds of content a skill can apply to. */
export const SKILL_CONTENT_TYPES = [
  'ideas',
  'post',
  'carousel',
  'video',
  'image',
  'blog'
] as const
export type SkillContentType = (typeof SKILL_CONTENT_TYPES)[number]

export const SKILL_CONTENT_LABELS: Record<SkillContentType, string> = {
  ideas: 'Ideas',
  post: 'Post text',
  carousel: 'Carousel slides',
  video: 'Video scripts',
  image: 'Images',
  blog: 'Blogs & articles'
}

/** Everything written, which is what a shared skill's instructions cover. */
export const WRITING_CONTENT_TYPES: SkillContentType[] = [
  'ideas',
  'post',
  'carousel',
  'video',
  'blog'
]

export function isSkillContentType(value: unknown): value is SkillContentType {
  return (
    typeof value === 'string' &&
    (SKILL_CONTENT_TYPES as readonly string[]).includes(value)
  )
}

/** A skill shipped with the app (./library). */
export type SharedSkill = {
  /** Stable handle; what an identity's off switch stores. */
  slug: string
  name: string
  /** One line for the Skills page: what it does. */
  description: string
  /**
   * Who it is for. Every condition given must hold; within one, any value
   * is enough. A skill with no condition would change every identity's
   * prompts, so the library has none.
   */
  when: {
    /** A brand (company) or a person; absent means both. */
    accountTypes?: AccountType[]
    /** Words looked for in the identity's industry (its headline when blank). */
    industries?: string[]
    /** Words looked for in who the identity writes for. */
    audiences?: string[]
    /** Absent means every platform, and blogs. */
    platforms?: PlatformId[]
  }
  /** For written content. */
  instructions: string
  /** Which written content; absent means all of it. */
  contentTypes?: SkillContentType[]
  /** For images. Without it, the skill leaves images alone. */
  imageInstructions?: string
}

/** An identity's own skill, as saved in preferences.identity_skills. */
export type IdentitySkill = {
  id: string
  name: string
  instructions: string
  /** Empty: every platform, and blogs. Otherwise those platforms only. */
  platforms: PlatformId[]
  /** At least one. */
  contentTypes: SkillContentType[]
  /** Switched off skills are kept but never sent. */
  active: boolean
}

export const IDENTITY_SKILL_LIMITS = {
  /** Skills one identity can save. */
  count: 12,
  name: 80,
  instructions: 1500
} as const

/**
 * The most skill text one call carries, and the most skills. Whole skills
 * are dropped past it (an identity's own first), never cut mid-rule. About
 * 1,000 tokens: a fraction of any generation prompt.
 */
export const SKILL_BUDGET = { chars: 4000, skills: 5 } as const

/** A skill that applies to an identity, as the engine holds it. */
export type ActiveSkill = {
  /** "identity:<id>", "shared:<slug>" or "shared:<slug>:image". */
  key: string
  name: string
  source: 'identity' | 'shared'
  /** Empty: every platform, and blogs. */
  platforms: PlatformId[]
  contentTypes: SkillContentType[]
  instructions: string
}

/** What one generation call writes, for picking its skills. */
export type SkillTarget = {
  contentTypes: SkillContentType[]
  /**
   * The platforms it is for: one for a post, several for an ideation run
   * across platforms, none for a blog, which goes out on no platform.
   */
  platforms: PlatformId[]
}

// ---------------------------------------------------------------------------
// Reading saved skills
// ---------------------------------------------------------------------------

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : ''

/**
 * An identity's saved skills, tolerating any shape: unknown platforms and
 * content types dropped, blank skills and repeated ids left out.
 */
export function cleanIdentitySkills(value: unknown): IdentitySkill[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: IdentitySkill[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as Record<string, unknown>
    const id = text(entry.id, 64)
    const name = text(entry.name, IDENTITY_SKILL_LIMITS.name)
    const instructions = text(entry.instructions, IDENTITY_SKILL_LIMITS.instructions)
    if (!id || !name || !instructions || seen.has(id)) continue
    const contentTypes = unique(
      (Array.isArray(entry.contentTypes) ? entry.contentTypes : []).filter(
        isSkillContentType
      )
    )
    if (contentTypes.length === 0) continue
    seen.add(id)
    out.push({
      id,
      name,
      instructions,
      platforms: unique(
        (Array.isArray(entry.platforms) ? entry.platforms : []).filter(isPlatformId)
      ),
      contentTypes,
      active: entry.active !== false
    })
  }
  return out.slice(0, IDENTITY_SKILL_LIMITS.count)
}

/** The shared skills an identity switched off, as known slugs. */
export function cleanDisabledSkills(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const known = new Set(SHARED_SKILLS.map(s => s.slug))
  return unique(value.filter((v): v is string => typeof v === 'string' && known.has(v)))
}

function unique<T>(values: T[]): T[] {
  return Array.from(new Set(values))
}

// ---------------------------------------------------------------------------
// Matching shared skills to an identity
// ---------------------------------------------------------------------------

/** What shared skills are matched on. */
export type SkillProfile = {
  accountType: AccountType
  /** The identity's industry, or its headline when no industry is saved. */
  industry: string
  /** Every description of who it writes for, on any platform. */
  audience: string
}

/** The words of an identity that shared skills are matched on. */
export function skillProfileOf(input: {
  account: {
    accountType?: string | null
    industry?: string | null
    headline?: string | null
  }
  audiences?: Array<{
    name: string
    jobTitles?: string[] | null
    seniority?: string[] | null
    industries?: string[] | null
  }>
  /** Who follows it on each platform (a channel note's audience). */
  channelAudiences?: Array<string | null | undefined>
}): SkillProfile {
  const audience = [
    ...(input.audiences ?? []).flatMap(a => [
      a.name,
      ...(a.jobTitles ?? []),
      ...(a.seniority ?? []),
      ...(a.industries ?? [])
    ]),
    ...(input.channelAudiences ?? [])
  ]
  return {
    accountType: parseAccountType(input.account.accountType),
    // The headline only stands in for a missing industry: a bio or an
    // offering names the customers' fields as often as the identity's own.
    industry:
      input.account.industry?.trim() || input.account.headline?.trim() || '',
    audience: audience
      .filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
      .join('\n')
  }
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Which of `words` is in `haystack` as a whole word or phrase (a plural "s"
 * or "es" allowed), ignoring case: "law" finds "Law firm", not "lawn care".
 * When several are, the one the text names first, the longest at the same
 * place, so "Dental clinic" reads as "dental", the way the identity put it.
 */
export function findKeyword(haystack: string, words: string[]): string | null {
  if (!haystack.trim()) return null
  let best: { phrase: string; at: number } | null = null
  for (const word of words) {
    const phrase = word.trim()
    if (!phrase) continue
    const pattern = escapeRegExp(phrase).replace(/\s+/g, '\\s+')
    const at = haystack.search(
      new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?:s|es)?(?![\\p{L}\\p{N}])`, 'iu')
    )
    if (
      at !== -1 &&
      (!best || at < best.at || (at === best.at && phrase.length > best.phrase.length))
    ) {
      best = { phrase, at }
    }
  }
  return best?.phrase ?? null
}

export type SharedSkillMatch = {
  applies: boolean
  /** Why it applies ("Industry mentions healthcare"); empty when it does not. */
  reasons: string[]
}

/** Whether a shared skill fits an identity, and why. */
export function matchSharedSkill(
  skill: SharedSkill,
  profile: SkillProfile
): SharedSkillMatch {
  const { accountTypes, industries, audiences } = skill.when
  const reasons: string[] = []
  if (accountTypes?.length) {
    if (!accountTypes.includes(profile.accountType)) return { applies: false, reasons: [] }
    reasons.push(profile.accountType === 'company' ? 'Posts as a brand' : 'Posts as a person')
  }
  if (industries?.length) {
    const found = findKeyword(profile.industry, industries)
    if (!found) return { applies: false, reasons: [] }
    reasons.push(`Industry mentions "${found}"`)
  }
  if (audiences?.length) {
    const found = findKeyword(profile.audience, audiences)
    if (!found) return { applies: false, reasons: [] }
    reasons.push(`Audience mentions "${found}"`)
  }
  // A skill with no condition about the identity is not matched to anyone.
  return reasons.length > 0 ? { applies: true, reasons } : { applies: false, reasons: [] }
}

/**
 * Every skill that applies to an identity, its own first (in its order),
 * then the shared ones that match it and are not switched off. Calls pick
 * from this with skillsFor.
 */
export function resolveSkills(input: {
  profile: SkillProfile
  identitySkills?: IdentitySkill[]
  disabledShared?: string[]
  /** The library; the app's own unless a test passes another. */
  shared?: SharedSkill[]
}): ActiveSkill[] {
  const off = new Set(input.disabledShared ?? [])
  const own: ActiveSkill[] = (input.identitySkills ?? [])
    .filter(s => s.active)
    .map(s => ({
      key: `identity:${s.id}`,
      name: s.name,
      source: 'identity',
      platforms: s.platforms,
      contentTypes: s.contentTypes,
      instructions: s.instructions
    }))
  const shared = (input.shared ?? SHARED_SKILLS)
    .filter(s => !off.has(s.slug) && matchSharedSkill(s, input.profile).applies)
    .flatMap((s): ActiveSkill[] => {
      const base = {
        name: s.name,
        source: 'shared' as const,
        platforms: s.when.platforms ?? []
      }
      return [
        {
          ...base,
          key: `shared:${s.slug}`,
          contentTypes: s.contentTypes ?? WRITING_CONTENT_TYPES,
          instructions: s.instructions
        },
        ...(s.imageInstructions
          ? [
              {
                ...base,
                key: `shared:${s.slug}:image`,
                contentTypes: ['image' as const],
                instructions: s.imageInstructions
              }
            ]
          : [])
      ]
    })
  return [...own, ...shared]
}

// ---------------------------------------------------------------------------
// Picking and rendering skills for one call
// ---------------------------------------------------------------------------

function fitsTarget(skill: ActiveSkill, target: SkillTarget): boolean {
  if (!skill.contentTypes.some(t => target.contentTypes.includes(t))) return false
  // A skill for some platforms never reaches a blog, which has none.
  if (skill.platforms.length === 0) return true
  return skill.platforms.some(p => target.platforms.includes(p))
}

/**
 * The skills one call carries: those for its content and platforms, in
 * order, within SKILL_BUDGET. A skill too long for what is left is skipped
 * and a shorter one after it may still fit.
 */
export function skillsFor(
  skills: ActiveSkill[] | undefined,
  target: SkillTarget
): ActiveSkill[] {
  const picked: ActiveSkill[] = []
  let chars = 0
  for (const skill of skills ?? []) {
    if (picked.length >= SKILL_BUDGET.skills) break
    if (!fitsTarget(skill, target)) continue
    const size = skill.name.length + skill.instructions.length
    if (chars + size > SKILL_BUDGET.chars) continue
    picked.push(skill)
    chars += size
  }
  return picked
}

const platformList = (ids: PlatformId[]) => ids.map(p => PLATFORMS[p].name).join(', ')

/**
 * The skills as prompt text, without a heading: each under its name. A skill
 * for only some of the call's platforms (an ideation run across several)
 * says which. Empty when none applies, so the prompt is left as it was.
 */
export function renderSkillsBody(
  skills: ActiveSkill[] | undefined,
  target: SkillTarget
): string {
  return skillsFor(skills, target)
    .map(skill => {
      const only =
        skill.platforms.length > 0 &&
        target.platforms.some(p => !skill.platforms.includes(p))
          ? ` (for ${platformList(skill.platforms.filter(p => target.platforms.includes(p)))} only)`
          : ''
      return `${skill.name}${only}:\n${skill.instructions.trim()}`
    })
    .join('\n\n')
}

/** The heading a written piece's skills go under. */
export const SKILLS_HEADING =
  'SKILLS FOR THIS AUTHOR — expertise chosen for this author and this kind of content. Apply what bears on this piece. It adds to the other rules and never overrides the truth rules or the guardrails.'

/** The skills under their heading, or '' when none applies. */
export function renderSkillsBlock(
  skills: ActiveSkill[] | undefined,
  target: SkillTarget
): string {
  const body = renderSkillsBody(skills, target)
  return body ? `${SKILLS_HEADING}\n${body}` : ''
}

/**
 * What a post's text is, as skill content. A video format's text is its
 * script; a carousel's caption also takes carousel skills. A post that goes
 * out with an uploaded video or an image is post text like any other.
 */
export function postContentTypes(
  media?: string | null,
  options?: { script?: boolean }
): SkillContentType[] {
  if (options?.script) return ['video']
  if (media === 'carousel') return ['post', 'carousel']
  return ['post']
}
