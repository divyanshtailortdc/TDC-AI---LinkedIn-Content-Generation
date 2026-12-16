'use server'

import { requireOwnedAccount } from '@/lib/account-guard'
import { getIdentity, IDENTITY_PATH } from '@/lib/identity'
import { requireUser } from '@/lib/session'
import {
  parseSkillFile,
  SKILL_CONTENT_TYPES,
  SKILL_LIMITS,
  SKILL_MODES,
  SKILL_TEMPLATES,
  templateSkills,
  WRITING_CONTENT_TYPES,
  type GoalSkills,
  type SkillContentType,
  type SkillRecord
} from '@/lib/skill-library'
import {
  createSkills,
  deleteSkill,
  listGoalSkills,
  listSkills,
  reorderSkills,
  setSkillState,
  SkillInputError,
  updateSkill,
  type SkillInput
} from '@/lib/skill-library/server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

/**
 * The Skills page and the skill pickers (src/components/skills). Every
 * action works on the active identity, checked to be the user's, and
 * returns a reason as a value: production React hides a thrown message.
 */

const SKILLS_PATH = `${IDENTITY_PATH}/skills`

type Result<T extends object> = ({ success: true } & T) | { success: false; error: string }

async function activeAccountId(userId: string): Promise<string> {
  const identity = await getIdentity()
  if (!identity) throw new SkillInputError('Set up your identity first.')
  await requireOwnedAccount(userId, identity.id)
  return identity.id
}

async function run<T extends object>(
  user: { id: string },
  work: (accountId: string) => Promise<T>
): Promise<Result<T>> {
  try {
    const accountId = await activeAccountId(user.id)
    const result = await work(accountId)
    revalidatePath(SKILLS_PATH)
    return { success: true, ...result }
  } catch (error) {
    if (error instanceof SkillInputError || error instanceof z.ZodError) {
      return {
        success: false,
        error:
          error instanceof z.ZodError
            ? error.issues[0]?.message || 'Invalid request.'
            : error.message
      }
    }
    if (error instanceof Error && error.message.endsWith('not found')) {
      return { success: false, error: 'Identity not found.' }
    }
    console.error('A skills action failed:', error)
    return { success: false, error: 'The skill could not be saved. Please try again.' }
  }
}

const IdSchema = z.string().uuid('That skill was deleted. Reload the page.')

const SkillPayloadSchema = z.object({
  name: z.string().max(SKILL_LIMITS.name + 20),
  description: z.string().max(SKILL_LIMITS.description + 20).optional(),
  instructions: z.string().max(SKILL_LIMITS.instructions + 200),
  contentTypes: z.array(z.enum(SKILL_CONTENT_TYPES)).max(SKILL_CONTENT_TYPES.length),
  platforms: z.array(z.string().max(20)).max(20),
  mode: z.enum(SKILL_MODES),
  active: z.boolean().optional()
})
export type SkillPayload = z.input<typeof SkillPayloadSchema>

/**
 * The identity's skills for a picker, with the skills its goals add to what
 * is written for them. Empty when there is no identity.
 */
export async function loadSkillLibrary(): Promise<
  Result<{ skills: SkillRecord[]; goals: GoalSkills[] }>
> {
  const user = await requireUser()
  try {
    const accountId = await activeAccountId(user.id)
    const [skills, goals] = await Promise.all([
      listSkills(accountId),
      listGoalSkills(accountId)
    ])
    return { success: true, skills, goals }
  } catch {
    return { success: true, skills: [], goals: [] }
  }
}

export async function addSkill(payload: SkillPayload) {
  const user = await requireUser()
  return run(user, async accountId => {
    const input = SkillPayloadSchema.parse(payload)
    const [skill] = await createSkills(accountId, [{ ...input, source: 'manual' }])
    return { skill: skill! }
  })
}

export async function saveSkill(skillId: string, payload: SkillPayload) {
  const user = await requireUser()
  return run(user, async accountId => {
    const input = SkillPayloadSchema.parse(payload)
    return { skill: await updateSkill(accountId, IdSchema.parse(skillId), input) }
  })
}

export async function setSkillActive(skillId: string, active: boolean) {
  const user = await requireUser()
  return run(user, async accountId => ({
    skill: await setSkillState(accountId, IdSchema.parse(skillId), { active: Boolean(active) })
  }))
}

export async function setSkillMode(skillId: string, mode: string) {
  const user = await requireUser()
  return run(user, async accountId => ({
    skill: await setSkillState(accountId, IdSchema.parse(skillId), {
      mode: z.enum(SKILL_MODES).parse(mode)
    })
  }))
}

export async function removeSkill(skillId: string) {
  const user = await requireUser()
  return run(user, async accountId => {
    await deleteSkill(accountId, IdSchema.parse(skillId))
    return {}
  })
}

export async function moveSkills(orderedIds: string[]) {
  const user = await requireUser()
  return run(user, async accountId => {
    await reorderSkills(accountId, z.array(IdSchema).max(SKILL_LIMITS.count * 2).parse(orderedIds))
    return { skills: await listSkills(accountId) }
  })
}

/**
 * A skill from an uploaded file (a SKILL.md or a text file), read in the
 * browser and sent as text. From a picker, `forPiece` names what is being
 * written: the skill also covers it, and is "when picked", so it is used
 * for this piece without changing every other one.
 */
export async function uploadSkill(
  text: string,
  fileName: string,
  forPiece?: { contentTypes: SkillContentType[] }
) {
  const user = await requireUser()
  return run(user, async accountId => {
    const content = z.string().max(SKILL_LIMITS.uploadBytes, 'The file is too large for a skill.').parse(text)
    const name = z.string().max(255).parse(fileName)
    if (!/\.(md|markdown|txt)$/i.test(name)) {
      throw new SkillInputError('Upload a .md or .txt file.')
    }
    let parsed
    try {
      parsed = parseSkillFile(content, name)
    } catch (error) {
      throw new SkillInputError(error instanceof Error ? error.message : 'The file could not be read.')
    }
    const wanted = forPiece
      ? z.array(z.enum(SKILL_CONTENT_TYPES)).max(SKILL_CONTENT_TYPES.length).parse(forPiece.contentTypes)
      : []
    const contentTypes = Array.from(
      new Set([...(parsed.contentTypes ?? WRITING_CONTENT_TYPES), ...wanted])
    )
    const input: SkillInput = {
      name: parsed.name,
      description: parsed.description,
      instructions: parsed.instructions,
      contentTypes,
      platforms: parsed.platforms ?? [],
      mode: forPiece ? 'on_demand' : 'always',
      source: 'upload'
    }
    const [skill] = await createSkills(accountId, [input])
    return { skill: skill! }
  })
}

/** Adds a template's skills (./templates), "always on". */
export async function addTemplate(slug: string) {
  const user = await requireUser()
  return run(user, async accountId => {
    const template = SKILL_TEMPLATES.find(t => t.slug === slug)
    if (!template) throw new SkillInputError('That template no longer exists.')
    const existing = await listSkills(accountId)
    if (existing.some(s => s.templateSlug === template.slug)) {
      throw new SkillInputError(`“${template.name}” is already in your skills.`)
    }
    const skills = await createSkills(
      accountId,
      templateSkills(template).map(s => ({
        ...s,
        platforms: [],
        mode: 'always' as const,
        source: 'template' as const,
        templateSlug: template.slug
      }))
    )
    return { skills }
  })
}
