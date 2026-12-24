import 'server-only'

import { db } from '@/db'
import { accountsTable, goalsTable, skillsTable, type Skill } from '@/db/schema'
import { PLATFORM_IDS } from '@/lib/platforms'
import { loadAiSkills } from '@/lib/ai-skills/server'
import { and, asc, eq, sql } from 'drizzle-orm'
import {
  addGoalSkills,
  chosenSkills,
  cleanContentTypes,
  cleanPlatforms,
  cleanSkillChoice,
  SKILL_LIMITS,
  SKILL_MODES,
  type ActiveSkill,
  type GoalSkills,
  type SkillChoice,
  type SkillContentType,
  type SkillMode,
  type SkillRecord,
  type SkillSource
} from '.'

/**
 * The skills table: reading an identity's library, and the changes the
 * Skills page, the pickers' Upload and Kavi make. Callers check the
 * identity is the user's first; every function here is scoped to it.
 */

export class SkillInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SkillInputError'
  }
}

export function toSkillRecord(row: Skill): SkillRecord {
  const contentTypes = cleanContentTypes(row.contentTypes)
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    // A row whose list was emptied by hand still means something written.
    contentTypes: contentTypes.length > 0 ? contentTypes : ['post'],
    platforms: cleanPlatforms(row.platforms),
    mode: (SKILL_MODES as readonly string[]).includes(row.mode) ? row.mode : 'always',
    active: row.active,
    source: row.source,
    templateSlug: row.templateSlug
  }
}

/** The identity's skills, in the library's order. */
export async function listSkills(accountId: string): Promise<SkillRecord[]> {
  const rows = await db
    .select()
    .from(skillsTable)
    .where(eq(skillsTable.accountId, accountId))
    .orderBy(asc(skillsTable.position), asc(skillsTable.createdAt))
  return rows.map(toSkillRecord)
}

/**
 * The identity's goals that add skills, as loadGenerationContext counts its
 * goals: a paused goal from before the identity was switched to another
 * company is the old company's, and adds nothing.
 */
export async function listGoalSkills(accountId: string): Promise<GoalSkills[]> {
  const [account, rows] = await Promise.all([
    db.query.accountsTable.findFirst({
      columns: { contextSince: true },
      where: eq(accountsTable.id, accountId)
    }),
    db
      .select({
        id: goalsTable.id,
        title: goalsTable.title,
        skillIds: goalsTable.skillIds,
        isActive: goalsTable.isActive,
        createdAt: goalsTable.createdAt
      })
      .from(goalsTable)
      .where(
        and(
          eq(goalsTable.accountId, accountId),
          sql`jsonb_array_length(${goalsTable.skillIds}) > 0`
        )
      )
  ])
  const since = account?.contextSince
  return rows
    .filter(g => !since || g.isActive || g.createdAt >= since)
    .map(g => ({ id: g.id, title: g.title, skillIds: cleanSkillChoice(g.skillIds) ?? [] }))
}

/**
 * The skills one generation uses (chosenSkills), with those its goals add
 * (addGoalSkills): the same skills loadGenerationContext gives the prompt,
 * for saving as "Written with". None while Skills is turned off (Settings →
 * Configurations). Never throws: a piece is still written, as before
 * skills, when they cannot be read.
 */
export async function loadChosenSkills(
  accountId: string,
  choice: SkillChoice | undefined,
  /** The goals the piece is written for; none: no goal adds skills. */
  goalIds: string[] = []
): Promise<ActiveSkill[]> {
  try {
    if (!(await loadAiSkills(accountId)).custom_skills.enabled) return []
    const [library, goals] = await Promise.all([
      listSkills(accountId),
      goalIds.length > 0 ? listGoalSkills(accountId) : Promise.resolve([])
    ])
    const named = goalIds.flatMap(id => goals.filter(g => g.id === id))
    return addGoalSkills(library, chosenSkills(library, choice), named)
  } catch (error) {
    console.error(`Could not read the skills of identity ${accountId}:`, error)
    return []
  }
}

/**
 * Skills asked for on top of a piece's own: the ones picked for it (`own`,
 * even none), or the "always on" ones when nothing was picked.
 */
export async function withOwnSkills(
  accountId: string,
  ids: string[],
  own: unknown
): Promise<SkillChoice> {
  const base =
    cleanSkillChoice(own) ??
    (await listSkills(accountId))
      .filter(s => s.active && s.mode === 'always')
      .map(s => s.id)
  return cleanSkillChoice([...ids, ...base])
}

export type SkillInput = {
  name: string
  description?: string
  instructions: string
  contentTypes: SkillContentType[]
  platforms: string[]
  mode: SkillMode
  active?: boolean
  source?: SkillSource
  templateSlug?: string | null
}

/** A skill's fields, checked, as the table saves them. */
function cleanInput(input: SkillInput) {
  const name = input.name.replace(/\s+/g, ' ').trim()
  const instructions = input.instructions.replace(/\r\n?/g, '\n').trim()
  const description = (input.description ?? '').replace(/\s+/g, ' ').trim()
  if (!name) throw new SkillInputError('Give the skill a name.')
  if (name.length > SKILL_LIMITS.name) {
    throw new SkillInputError(`Keep the name under ${SKILL_LIMITS.name} characters.`)
  }
  if (description.length > SKILL_LIMITS.description) {
    throw new SkillInputError(
      `Keep the description under ${SKILL_LIMITS.description} characters.`
    )
  }
  if (instructions.length < 10) {
    throw new SkillInputError('Write what the skill should tell the AI.')
  }
  if (instructions.length > SKILL_LIMITS.instructions) {
    throw new SkillInputError(
      `Keep the instructions under ${SKILL_LIMITS.instructions.toLocaleString('en-US')} characters.`
    )
  }
  const contentTypes = cleanContentTypes(input.contentTypes)
  if (contentTypes.length === 0) {
    throw new SkillInputError('Pick at least one kind of content.')
  }
  const platforms = cleanPlatforms(input.platforms)
  if (!(SKILL_MODES as readonly string[]).includes(input.mode)) {
    throw new SkillInputError('Choose when the skill is used.')
  }
  return {
    name,
    description,
    instructions,
    contentTypes,
    // Every platform picked is the same as none: all of them, and blogs.
    platforms: platforms.length === PLATFORM_IDS.length ? [] : platforms,
    mode: input.mode
  }
}

/** Adds skills at the end of the library, refusing past SKILL_LIMITS.count. */
export async function createSkills(
  accountId: string,
  inputs: SkillInput[]
): Promise<SkillRecord[]> {
  const values = inputs.map(input => ({
    ...cleanInput(input),
    active: input.active ?? true,
    source: input.source ?? 'manual',
    templateSlug: input.templateSlug ?? null
  }))
  const rows = await db.transaction(async tx => {
    // One add at a time per identity, so the count and positions hold.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`skills:${accountId}`}))`)
    const [stats] = await tx
      .select({
        count: sql<number>`count(*)::int`,
        last: sql<number>`coalesce(max(${skillsTable.position}), -1)::int`
      })
      .from(skillsTable)
      .where(eq(skillsTable.accountId, accountId))
    const count = stats?.count ?? 0
    if (count + values.length > SKILL_LIMITS.count) {
      throw new SkillInputError(
        `An identity can have ${SKILL_LIMITS.count} skills. Delete one first.`
      )
    }
    const start = (stats?.last ?? -1) + 1
    return tx
      .insert(skillsTable)
      .values(values.map((v, i) => ({ ...v, accountId, position: start + i })))
      .returning()
  })
  return rows.map(toSkillRecord)
}

async function findOwnedSkill(accountId: string, skillId: string) {
  const [row] = await db
    .select()
    .from(skillsTable)
    .where(and(eq(skillsTable.id, skillId), eq(skillsTable.accountId, accountId)))
    .limit(1)
  if (!row) throw new SkillInputError('That skill was deleted. Reload the page.')
  return row
}

export async function updateSkill(
  accountId: string,
  skillId: string,
  input: SkillInput
): Promise<SkillRecord> {
  await findOwnedSkill(accountId, skillId)
  const [row] = await db
    .update(skillsTable)
    .set({
      ...cleanInput(input),
      ...(input.active !== undefined && { active: input.active }),
      updatedAt: new Date()
    })
    .where(and(eq(skillsTable.id, skillId), eq(skillsTable.accountId, accountId)))
    .returning()
  return toSkillRecord(row!)
}

/** Switches a skill on or off, or between "always on" and "when picked". */
export async function setSkillState(
  accountId: string,
  skillId: string,
  state: { active?: boolean; mode?: SkillMode }
): Promise<SkillRecord> {
  await findOwnedSkill(accountId, skillId)
  if (state.mode && !(SKILL_MODES as readonly string[]).includes(state.mode)) {
    throw new SkillInputError('Choose when the skill is used.')
  }
  const [row] = await db
    .update(skillsTable)
    .set({
      ...(state.active !== undefined && { active: state.active }),
      ...(state.mode && { mode: state.mode }),
      updatedAt: new Date()
    })
    .where(and(eq(skillsTable.id, skillId), eq(skillsTable.accountId, accountId)))
    .returning()
  return toSkillRecord(row!)
}

export async function deleteSkill(accountId: string, skillId: string): Promise<void> {
  await db
    .delete(skillsTable)
    .where(and(eq(skillsTable.id, skillId), eq(skillsTable.accountId, accountId)))
}

/** Puts the library in this order; ids not given keep their place after them. */
export async function reorderSkills(accountId: string, orderedIds: string[]): Promise<void> {
  const rows = await db
    .select({ id: skillsTable.id })
    .from(skillsTable)
    .where(eq(skillsTable.accountId, accountId))
    .orderBy(asc(skillsTable.position), asc(skillsTable.createdAt))
  const known = new Set(rows.map(r => r.id))
  const first = orderedIds.filter(id => known.has(id))
  const order = [...new Set(first), ...rows.map(r => r.id).filter(id => !first.includes(id))]
  await db.transaction(async tx => {
    for (const [position, id] of order.entries()) {
      await tx
        .update(skillsTable)
        .set({ position })
        .where(and(eq(skillsTable.id, id), eq(skillsTable.accountId, accountId)))
    }
  })
}
