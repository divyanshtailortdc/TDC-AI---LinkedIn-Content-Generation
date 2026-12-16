import type { PlatformId } from '../platforms'

/**
 * The shapes and limits of an identity's skills, with no imports the schema
 * cannot load (src/db/schema.ts reads these). The logic is in ./index.
 */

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
  /** Suggest Goals uses these too: goals steer ideas. */
  ideas: 'Ideas & goals',
  post: 'Post text',
  carousel: 'Carousel slides',
  video: 'Video scripts',
  image: 'Images',
  blog: 'Blogs & articles'
}

/**
 * Everything written: what a new skill applies to at first. Images are left
 * for the user to add, since a rule written for text rarely belongs in a
 * picture.
 */
export const WRITING_CONTENT_TYPES: SkillContentType[] = [
  'ideas',
  'post',
  'carousel',
  'video',
  'blog'
]

/**
 * always: used whenever it fits what is written, unless unticked for one
 * piece. on_demand: used only when picked for a piece.
 */
export const SKILL_MODES = ['always', 'on_demand'] as const
export type SkillMode = (typeof SKILL_MODES)[number]

export const SKILL_MODE_LABELS: Record<SkillMode, string> = {
  always: 'Always on',
  on_demand: 'When picked'
}

export const SKILL_SOURCES = ['manual', 'upload', 'template'] as const
export type SkillSource = (typeof SKILL_SOURCES)[number]

export const SKILL_LIMITS = {
  /** Skills one identity can keep. */
  count: 30,
  name: 80,
  description: 200,
  instructions: 30_000,
  /** The largest file Upload reads: a SKILL.md, or a plain text file. */
  uploadBytes: 64 * 1024
} as const

/**
 * The most skill text one call carries, and the most skills. Whole skills
 * are dropped past it, in the library's order, never cut mid-rule. About
 * 10,000 tokens: room for one long uploaded SKILL.md plus a few short skills.
 */
export const SKILL_BUDGET = { chars: 40_000, skills: 6 } as const

/** A saved skill, as the Skills page and the pickers show it. */
export type SkillRecord = {
  id: string
  name: string
  description: string
  instructions: string
  /** At least one. */
  contentTypes: SkillContentType[]
  /** Empty: every platform, and blogs. Otherwise those platforms only. */
  platforms: PlatformId[]
  mode: SkillMode
  /** Switched off skills are kept but never sent, and never offered. */
  active: boolean
  source: SkillSource
  /** The template it was added from, if any (./templates). */
  templateSlug: string | null
}

/** A skill a piece was written with, as saved beside it ("Written with"). */
export type SkillUse = { id: string; name: string }

/**
 * A goal that adds skills (picked on the goal) to everything written for
 * it, whatever is picked for the piece: the pickers show them locked.
 */
export type GoalSkills = { id: string; title: string; skillIds: string[] }

/**
 * Which skills one generation uses: null for the identity's default (its
 * active "always on" skills), or exactly the skills with these ids (still
 * only those that fit what is written).
 */
export type SkillChoice = string[] | null
