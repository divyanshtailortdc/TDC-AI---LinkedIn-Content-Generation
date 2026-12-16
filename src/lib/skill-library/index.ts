import { parseAccountType, type AccountType } from '@/lib/identity-profile'
import { isPlatformId, PLATFORMS, type PlatformId } from '@/lib/platforms'
import { SKILL_TEMPLATES, type SkillTemplate } from './templates'
import {
  SKILL_BUDGET,
  SKILL_CONTENT_TYPES,
  SKILL_LIMITS,
  type GoalSkills,
  type SkillChoice,
  type SkillContentType,
  type SkillRecord,
  type SkillUse
} from './types'

export * from './types'
export { SKILL_TEMPLATES, type SkillTemplate }

/**
 * Skills: an identity's own rules for the AI, added to the prompt of every
 * piece they fit (its kind of content and its platform). Not to be confused
 * with src/lib/ai/skills, where each "skill" is one model call (ideation,
 * drafting, a blog plan), nor with Robin's skills (src/lib/assistant); these
 * are the guidance those calls read.
 *
 * Saved in the skills table, one row each, written on the Skills page,
 * uploaded as a SKILL.md or added from a template (./templates). An "always
 * on" skill is used whenever it fits; a "when picked" one only when it is
 * ticked in a picker (Regenerate, Create posts, a run, a blog). A picker's
 * ticks are a SkillChoice that travels with the work: on the run, its ideas,
 * the blog, the media job.
 *
 * Picking costs no model call: a skill costs only its own words in the
 * prompt, and a prompt with none is unchanged.
 *
 * Pure: imported by server code and the browser.
 */

export function isSkillContentType(value: unknown): value is SkillContentType {
  return (
    typeof value === 'string' &&
    (SKILL_CONTENT_TYPES as readonly string[]).includes(value)
  )
}

/** A skill as one generation call holds it. */
export type ActiveSkill = {
  id: string
  name: string
  /** Empty: every platform, and blogs. */
  platforms: PlatformId[]
  contentTypes: SkillContentType[]
  instructions: string
  /**
   * Added by goals (addGoalSkills) and not by all of the call's goals: the
   * titles of those that add it, so the prompt says what it is for.
   */
  forGoals?: string[]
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A SkillChoice from untrusted input: null stays null (the default), a list
 * keeps its distinct ids. Anything else is null.
 */
export function cleanSkillChoice(value: unknown): SkillChoice {
  if (!Array.isArray(value)) return null
  return Array.from(
    new Set(value.filter((v): v is string => typeof v === 'string' && UUID.test(v)))
  ).slice(0, SKILL_LIMITS.count)
}

/** A saved row's lists, tolerating any shape. */
export function cleanContentTypes(value: unknown): SkillContentType[] {
  return Array.isArray(value) ? unique(value.filter(isSkillContentType)) : []
}

export function cleanPlatforms(value: unknown): PlatformId[] {
  return Array.isArray(value) ? unique(value.filter(isPlatformId)) : []
}

function unique<T>(values: T[]): T[] {
  return Array.from(new Set(values))
}

/** Whether a skill applies to what a call writes. */
export function fitsTarget(
  skill: Pick<ActiveSkill, 'contentTypes' | 'platforms'>,
  target: SkillTarget
): boolean {
  if (!skill.contentTypes.some(t => target.contentTypes.includes(t))) return false
  // A skill for some platforms never reaches a blog, which has none.
  if (skill.platforms.length === 0) return true
  return skill.platforms.some(p => target.platforms.includes(p))
}

/**
 * The skills one generation uses, in the library's order: with no choice,
 * the active "always on" ones; with one, the active skills it names.
 */
export function chosenSkills(
  library: SkillRecord[],
  choice: SkillChoice | undefined
): ActiveSkill[] {
  const picked = choice ? new Set(choice) : null
  return library
    .filter(s => s.active && (picked ? picked.has(s.id) : s.mode === 'always'))
    .map(toActiveSkill)
}

function toActiveSkill(s: SkillRecord): ActiveSkill {
  return {
    id: s.id,
    name: s.name,
    platforms: s.platforms,
    contentTypes: s.contentTypes,
    instructions: s.instructions
  }
}

/**
 * A call's skills with the ones its goals add: each goal's own skills (picked
 * on the goal), active, on top of `chosen`, all in the library's order. A
 * skill only some of the call's goals add (an ideation run for several) is
 * marked with their titles.
 */
export function addGoalSkills(
  library: SkillRecord[],
  chosen: ActiveSkill[],
  goals: Array<{ title: string; skillIds?: unknown }>
): ActiveSkill[] {
  const byGoal = goals.map(g => ({
    title: g.title,
    ids: new Set(cleanSkillChoice(g.skillIds) ?? [])
  }))
  if (!byGoal.some(g => g.ids.size > 0)) return chosen
  const kept = new Map(chosen.map(s => [s.id, s]))
  return library.flatMap(s => {
    const own = kept.get(s.id)
    if (own) return [own]
    if (!s.active) return []
    const titles = byGoal.filter(g => g.ids.has(s.id)).map(g => g.title)
    if (titles.length === 0) return []
    return [
      titles.length < byGoal.length
        ? { ...toActiveSkill(s), forGoals: titles }
        : toActiveSkill(s)
    ]
  })
}

/**
 * The goals an idea's posts are written for, as loadIdeaContext reads them:
 * all it serves, else its one goal from before ideas had several.
 */
export function ideaGoalIds(idea: { goalId?: string | null; goalIds?: unknown }): string[] {
  const many = cleanSkillChoice(idea.goalIds) ?? []
  return many.length > 0 ? many : idea.goalId ? [idea.goalId] : []
}

/**
 * The skills the goals a piece is written for add to it (addGoalSkills),
 * each with the titles of the goals that add it. They are used whatever is
 * picked, so a picker shows them ticked and locked.
 */
export function goalSkillTitles(
  goals: GoalSkills[],
  goalIds: string[] | null | undefined
): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const id of new Set(goalIds ?? [])) {
    const goal = goals.find(g => g.id === id)
    for (const skillId of goal?.skillIds ?? []) {
      out.set(skillId, [...(out.get(skillId) ?? []), goal!.title])
    }
  }
  return out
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

/** What a piece is saved with as "Written with": the skills its call carried. */
export function skillsUsedFor(
  skills: ActiveSkill[] | undefined,
  target: SkillTarget
): SkillUse[] {
  return skillsFor(skills, target).map(s => ({ id: s.id, name: s.name }))
}

/** Several calls' skills as one list, each skill once. */
export function mergeSkillUses(...lists: Array<SkillUse[] | null | undefined>): SkillUse[] {
  const seen = new Map<string, SkillUse>()
  for (const list of lists) for (const use of list ?? []) seen.set(use.id, use)
  return [...seen.values()]
}

/** A saved "Written with" list, tolerating any shape; null when there is none. */
export function cleanSkillUses(value: unknown): SkillUse[] | null {
  if (!Array.isArray(value)) return null
  return value.flatMap(v =>
    v && typeof v === 'object' &&
    typeof (v as SkillUse).id === 'string' &&
    typeof (v as SkillUse).name === 'string'
      ? [{ id: (v as SkillUse).id, name: (v as SkillUse).name }]
      : []
  )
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
      const goals = skill.forGoals?.length
        ? ` (only for what serves the goal${skill.forGoals.length > 1 ? 's' : ''} ${skill.forGoals.map(t => `"${t}"`).join(', ')})`
        : ''
      return `${skill.name}${only}${goals}:\n${skill.instructions.trim()}`
    })
    .join('\n\n')
}

/** The heading a piece's skills go under. */
export const SKILLS_HEADING =
  "SKILLS — the author's own rules for this kind of content. Follow them wherever they bear on this piece. They add to the other rules and never override the truth rules, the guardrails or the platform's limits."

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

/**
 * The skills a picker starts with ticked, of those that fit: `initial` when
 * the work already has a choice (ideas from a run with picked skills);
 * otherwise the active "always on" ones, plus those the piece was written
 * with before (Regenerate keeps a skill picked for it last time).
 */
export function defaultPickedIds(
  library: SkillRecord[],
  options?: {
    target?: SkillTarget
    usedBefore?: SkillUse[] | null
    initial?: string[] | null
  }
): string[] {
  const usable = library.filter(
    s => s.active && (!options?.target || fitsTarget(s, options.target))
  )
  if (options?.initial) {
    const initial = new Set(options.initial)
    return usable.filter(s => initial.has(s.id)).map(s => s.id)
  }
  const used = new Set((options?.usedBefore ?? []).map(u => u.id))
  return usable.filter(s => s.mode === 'always' || used.has(s.id)).map(s => s.id)
}

// ---------------------------------------------------------------------------
// Uploaded skill files
// ---------------------------------------------------------------------------

export type ParsedSkillFile = {
  name: string
  description: string
  instructions: string
  /** From a `content:` or `platforms:` line in the front matter, if given. */
  contentTypes?: SkillContentType[]
  platforms?: PlatformId[]
}

const clip = (value: string, max: number) => value.trim().slice(0, max).trim()

const unquote = (value: string) => {
  const raw = value.trim()
  // Written by skillToFile with JSON.stringify: escapes decoded.
  if (/^".*"$/.test(raw)) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed === 'string') return parsed.trim()
    } catch {
      // Not JSON: quotes stripped below.
    }
  }
  return raw.replace(/^(['"])(.*)\1$/, '$2').trim()
}

/** A front-matter list: `[a, b]`, `a, b` or YAML lines starting with "-". */
function frontMatterList(raw: string | undefined): string[] {
  if (!raw) return []
  return raw
    .replace(/^\[|\]$/g, '')
    .split(/[,\n]/)
    .map(s => unquote(s.replace(/^\s*-\s*/, '')).toLowerCase())
    .filter(Boolean)
}

/**
 * A skill from an uploaded file: a SKILL.md (front matter with `name` and
 * `description`, then the instructions in markdown, as Claude's skills are
 * written) or any plain text or markdown file. Without a name in the front
 * matter, the first heading names it, else the file name. Throws a message
 * for the user when there is nothing to use.
 */
export function parseSkillFile(text: string, fileName: string): ParsedSkillFile {
  let content = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  const meta: Record<string, string> = {}
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(content)
  if (front) {
    content = content.slice(front[0].length)
    let key: string | null = null
    for (const line of front[1]!.split('\n')) {
      const pair = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line)
      if (pair) {
        key = pair[1]!.toLowerCase()
        meta[key] = pair[2] ?? ''
      } else if (key && /^\s+\S/.test(line)) {
        // A value continued on the next lines, or a YAML list.
        meta[key] = `${meta[key]}\n${line}`
      }
    }
  }

  let name = unquote(meta.name ?? '')
  let body = content.trim()
  if (!name) {
    const heading = /^#{1,3}\s+(.+)$/m.exec(body)
    if (heading && body.indexOf(heading[0]) === 0) {
      name = heading[1]!.trim()
      body = body.slice(heading[0].length).trim()
    } else {
      name = fileName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim()
    }
  }
  if (/^skill$/i.test(name)) name = 'Uploaded skill'

  if (!body) throw new Error('The file has no instructions in it.')
  if (body.length > SKILL_LIMITS.instructions) {
    throw new Error(
      `The instructions are ${body.length.toLocaleString('en-US')} characters; a skill can have ${SKILL_LIMITS.instructions.toLocaleString('en-US')}. Shorten the file and upload it again.`
    )
  }

  const contentTypes = frontMatterList(meta.content ?? meta['content-types'])
    .map(t => (t === 'posts' ? 'post' : t === 'blogs' ? 'blog' : t))
    .filter(isSkillContentType)
  const platforms = frontMatterList(meta.platforms).filter(isPlatformId)
  return {
    name: clip(name || 'Uploaded skill', SKILL_LIMITS.name),
    description: clip(unquote((meta.description ?? '').replace(/\n\s*/g, ' ')), SKILL_LIMITS.description),
    instructions: body,
    ...(contentTypes.length > 0 && { contentTypes: unique(contentTypes) }),
    ...(platforms.length > 0 && { platforms: unique(platforms) })
  }
}

/** A skill as a SKILL.md, for Download: what parseSkillFile reads back. */
export function skillToFile(
  skill: Pick<SkillRecord, 'name' | 'description' | 'instructions' | 'contentTypes' | 'platforms'>
): string {
  const line = (value: string) => JSON.stringify(value)
  return [
    '---',
    `name: ${line(skill.name)}`,
    `description: ${line(skill.description)}`,
    `content: [${skill.contentTypes.join(', ')}]`,
    ...(skill.platforms.length > 0 ? [`platforms: [${skill.platforms.join(', ')}]`] : []),
    '---',
    '',
    skill.instructions.trim(),
    ''
  ].join('\n')
}

// ---------------------------------------------------------------------------
// Suggesting templates
// ---------------------------------------------------------------------------

/** What templates are suggested on. */
export type SkillProfile = {
  accountType: AccountType
  /** The identity's industry, or its headline when no industry is saved. */
  industry: string
  /** Every description of who it writes for, on any platform. */
  audience: string
}

/** The words of an identity that templates are suggested on. */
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
    industry: input.account.industry?.trim() || input.account.headline?.trim() || '',
    audience: audience
      .filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
      .join('\n')
  }
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Which of `words` is in `haystack` as a whole word or phrase (a plural "s"
 * or "es" allowed), ignoring case: "law" finds "Law firm", not "lawn care".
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

/** Why a template is suggested for an identity ("Industry mentions “dental”"), or null. */
export function templateSuggestion(
  template: SkillTemplate,
  profile: SkillProfile
): string | null {
  const { accountTypes, industries, audiences } = template.suggestWhen
  if (accountTypes?.length && !accountTypes.includes(profile.accountType)) return null
  const industry = industries?.length ? findKeyword(profile.industry, industries) : null
  if (industry) return `Industry mentions “${industry}”`
  const audience = audiences?.length ? findKeyword(profile.audience, audiences) : null
  if (audience) return `Audience mentions “${audience}”`
  return null
}

/** The skills a template adds: its writing rules, and its image rules apart. */
export function templateSkills(template: SkillTemplate): Array<{
  name: string
  description: string
  instructions: string
  contentTypes: SkillContentType[]
}> {
  const writing = template.contentTypes ?? ['ideas', 'post', 'carousel', 'video', 'blog']
  return [
    {
      name: template.name,
      description: template.description,
      instructions: template.instructions,
      contentTypes: writing
    },
    ...(template.imageInstructions
      ? [
          {
            name: clip(`${template.name} (images)`, SKILL_LIMITS.name),
            description: `What images for ${template.name.toLowerCase()} may show.`,
            instructions: template.imageInstructions,
            contentTypes: ['image' as const]
          }
        ]
      : [])
  ]
}
