/**
 * The AI capabilities an identity can turn on or off (Settings →
 * Configurations). Pure: no server or DB imports, so the schema,
 * the pipeline, the UI and tests share it.
 *
 * Not to be confused with the Skills page (src/lib/skill-library), which
 * holds the identity's own written rules for the AI. These are the app's
 * built-in capabilities.
 *
 * Every switch is saved in preferences.ai_skills (jsonb).
 *
 * Learned Preferences is not one of them: it keeps its own switch on its
 * own page and is never read or changed from here.
 *
 * Adding a capability: add its id here with its definition, and read it with
 * isAiSkillEnabled where the work happens. Settings → Configurations shows it without
 * other changes.
 */

export const AI_SKILL_IDS = [
  'custom_skills',
  'competitor_intelligence',
  'content_gap_finder',
  'trend_intelligence',
  'humanization'
] as const

export type AiSkillId = (typeof AI_SKILL_IDS)[number]

export type AiSkillDefinition = {
  id: AiSkillId
  name: string
  /** What it is for, in one short line: shown under its name. */
  description: string
  /** Said once it is turned on (a toast). */
  whenOn: string
  /** Said once it is turned off (a toast). */
  whenOff: string
  /** Its state for an identity that never set it (existing identities keep today's behaviour). */
  defaultEnabled: boolean
  /** Platforms it applies to; empty means every platform. */
  platforms: readonly string[]
  /** It can spend AI credits on its own, without someone pressing a button. */
  runsInBackground: boolean
}

export const AI_SKILLS: Record<AiSkillId, AiSkillDefinition> = {
  custom_skills: {
    id: 'custom_skills',
    name: 'Skills',
    description: 'Your own writing rules, from the Skills page.',
    whenOn: 'Your skills are used and can be picked again.',
    whenOff: 'No skill is used or offered. Your skills are kept.',
    defaultEnabled: true,
    platforms: [],
    runsInBackground: false
  },
  competitor_intelligence: {
    id: 'competitor_intelligence',
    name: 'Competitor Intelligence',
    description: 'Researches your competitors so ideas stand apart.',
    whenOn: 'Competitor research runs in the background.',
    whenOff: 'No research runs. Your competitors are kept.',
    defaultEnabled: false,
    platforms: [],
    runsInBackground: true
  },
  content_gap_finder: {
    id: 'content_gap_finder',
    name: 'Content Gap Finder',
    description: 'Finds what is missing in an idea or post.',
    whenOn: '"Find content gaps" shows on ideas and posts.',
    whenOff: 'The gap check is hidden.',
    defaultEnabled: true,
    platforms: [],
    runsInBackground: false
  },
  trend_intelligence: {
    id: 'trend_intelligence',
    name: 'Trend Intelligence',
    description: "Adds this week's news and trends to runs.",
    whenOn: 'Runs scan recent news and trends.',
    whenOff: 'Runs skip the news and trend scan.',
    defaultEnabled: true,
    platforms: [],
    runsInBackground: false
  },
  humanization: {
    id: 'humanization',
    name: 'Humanization',
    description: 'Rewrites posts that sound AI-written.',
    whenOn: 'Posts are checked for AI-sounding writing.',
    whenOff: 'The AI-writing check is skipped.',
    defaultEnabled: true,
    platforms: ['linkedin'],
    runsInBackground: false
  }
}

/** Refresh intervals offered for competitor research, in days. */
export const COMPETITOR_REFRESH_DAY_OPTIONS = [7, 14, 30] as const
export const DEFAULT_COMPETITOR_REFRESH_DAYS = 14

/** What preferences.ai_skills holds. Every key optional: absent means the default. */
export type AiSkillSettings = {
  custom_skills?: { enabled?: boolean }
  competitor_intelligence?: { enabled?: boolean; refreshDays?: number }
  content_gap_finder?: { enabled?: boolean }
  trend_intelligence?: { enabled?: boolean }
  humanization?: { enabled?: boolean }
}

/** preferences.ai_skills with every default filled in. */
export type ResolvedAiSkills = {
  custom_skills: { enabled: boolean }
  competitor_intelligence: { enabled: boolean; refreshDays: number }
  content_gap_finder: { enabled: boolean }
  trend_intelligence: { enabled: boolean }
  humanization: { enabled: boolean }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function enabledOf(raw: unknown, id: AiSkillId): boolean {
  const entry = isRecord(raw) ? raw[id] : undefined
  const value = isRecord(entry) ? entry.enabled : undefined
  return typeof value === 'boolean' ? value : AI_SKILLS[id].defaultEnabled
}

function refreshDaysOf(raw: unknown): number {
  const entry = isRecord(raw) ? raw.competitor_intelligence : undefined
  const value = isRecord(entry) ? entry.refreshDays : undefined
  return typeof value === 'number' &&
    (COMPETITOR_REFRESH_DAY_OPTIONS as readonly number[]).includes(value)
    ? value
    : DEFAULT_COMPETITOR_REFRESH_DAYS
}

/** Reads preferences.ai_skills (any shape, from any age of row) with defaults. */
export function resolveAiSkills(raw: unknown): ResolvedAiSkills {
  return {
    custom_skills: { enabled: enabledOf(raw, 'custom_skills') },
    competitor_intelligence: {
      enabled: enabledOf(raw, 'competitor_intelligence'),
      refreshDays: refreshDaysOf(raw)
    },
    content_gap_finder: { enabled: enabledOf(raw, 'content_gap_finder') },
    trend_intelligence: { enabled: enabledOf(raw, 'trend_intelligence') },
    humanization: { enabled: enabledOf(raw, 'humanization') }
  }
}

/**
 * Whether a capability is on, from resolved preferences. Contexts
 * built without aiSkills (tests, older callers) get the defaults, which are
 * today's behaviour.
 */
export function isAiSkillEnabled(
  prefs: { aiSkills?: ResolvedAiSkills } | null | undefined,
  id: AiSkillId
): boolean {
  const resolved = prefs?.aiSkills
  return resolved ? resolved[id].enabled : AI_SKILLS[id].defaultEnabled
}

/**
 * The settings to save after turning one capability on or off: every other
 * capability's saved value is kept as it was, so switches never affect each
 * other.
 */
export function withAiSkillEnabled(
  saved: unknown,
  id: AiSkillId,
  enabled: boolean
): AiSkillSettings {
  const base: AiSkillSettings = isRecord(saved)
    ? { ...(saved as AiSkillSettings) }
    : {}
  return { ...base, [id]: { ...(isRecord(base[id]) ? base[id] : {}), enabled } }
}

/** The settings to save after changing how often competitors are researched. */
export function withCompetitorRefreshDays(
  saved: unknown,
  days: number
): AiSkillSettings {
  if (!(COMPETITOR_REFRESH_DAY_OPTIONS as readonly number[]).includes(days)) {
    throw new Error(
      `Refresh interval must be one of ${COMPETITOR_REFRESH_DAY_OPTIONS.join(', ')} days.`
    )
  }
  const base: AiSkillSettings = isRecord(saved)
    ? { ...(saved as AiSkillSettings) }
    : {}
  return {
    ...base,
    competitor_intelligence: {
      ...(base.competitor_intelligence ?? {}),
      refreshDays: days
    }
  }
}

export function isAiSkillId(value: unknown): value is AiSkillId {
  return (
    typeof value === 'string' &&
    (AI_SKILL_IDS as readonly string[]).includes(value)
  )
}
