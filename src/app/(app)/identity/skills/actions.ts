'use server'

import { db } from '@/db'
import { preferencesTable } from '@/db/schema'
import { requireOwnedAccount } from '@/lib/account-guard'
import { IDENTITY_PATH } from '@/lib/identity-path'
import { tooLong } from '@/lib/identity-profile'
import { PLATFORM_IDS } from '@/lib/platforms'
import { requireUser } from '@/lib/session'
import { setupAction } from '@/lib/setup-action'
import {
  AccountIdSchema,
  parseSetupPayload,
  SetupInputError
} from '@/lib/setup-payloads'
import {
  cleanDisabledSkills,
  cleanIdentitySkills,
  IDENTITY_SKILL_LIMITS,
  SHARED_SKILLS,
  SKILL_CONTENT_TYPES,
  type IdentitySkill
} from '@/lib/skill-library'
import { eq } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

/**
 * The Skills step: an identity's own skills and its off switches for shared
 * ones, both saved on its preferences row (src/lib/skill-library). Each
 * change saves on the spot and returns the list as it now stands.
 */

const SKILLS_PATH = `${IDENTITY_PATH}/skills`

const SkillPayloadSchema = z.object({
  /** Absent for a new skill. */
  id: z.string().max(64).optional(),
  name: z
    .string()
    .trim()
    .min(1, 'Give the skill a name.')
    .max(IDENTITY_SKILL_LIMITS.name, tooLong('Name', IDENTITY_SKILL_LIMITS.name)),
  instructions: z
    .string()
    .trim()
    .min(10, 'Write what the skill should tell the AI.')
    .max(
      IDENTITY_SKILL_LIMITS.instructions,
      tooLong('Instructions', IDENTITY_SKILL_LIMITS.instructions)
    ),
  platforms: z.array(z.enum(PLATFORM_IDS)).max(PLATFORM_IDS.length),
  contentTypes: z
    .array(z.enum(SKILL_CONTENT_TYPES))
    .min(1, 'Pick at least one kind of content.')
    .max(SKILL_CONTENT_TYPES.length),
  active: z.boolean()
})
export type SkillPayload = z.input<typeof SkillPayloadSchema>

const SkillIdSchema = z.string().min(1).max(64)
const SlugSchema = z
  .string()
  .refine(slug => SHARED_SKILLS.some(s => s.slug === slug), 'Unknown skill.')

type SkillLists = { identitySkills: IdentitySkill[]; disabledSkills: string[] }

/**
 * Changes the identity's saved skills in one transaction, its preferences
 * row locked so two changes never overwrite each other. Makes the row when
 * an identity from before preferences existed has none.
 */
async function changeSkills(
  user: { id: string },
  rawAccountId: unknown,
  change: (lists: SkillLists) => SkillLists
): Promise<SkillLists> {
  const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
  await requireOwnedAccount(user.id, accountId)
  const next = await db.transaction(async tx => {
    await tx.insert(preferencesTable).values({ accountId }).onConflictDoNothing()
    const [row] = await tx
      .select({
        identitySkills: preferencesTable.identitySkills,
        disabledSkills: preferencesTable.disabledSkills
      })
      .from(preferencesTable)
      .where(eq(preferencesTable.accountId, accountId))
      .for('update')
    const lists = change({
      identitySkills: cleanIdentitySkills(row?.identitySkills),
      disabledSkills: cleanDisabledSkills(row?.disabledSkills)
    })
    await tx
      .update(preferencesTable)
      .set({ ...lists, updatedAt: new Date() })
      .where(eq(preferencesTable.accountId, accountId))
    return lists
  })
  revalidatePath(SKILLS_PATH)
  return next
}

/** Adds a skill, or replaces the one with the payload's id. */
export async function saveIdentitySkill(rawAccountId: string, rawPayload: SkillPayload) {
  const user = await requireUser()
  return setupAction(async () => {
    const payload = parseSetupPayload(SkillPayloadSchema, rawPayload)
    return changeSkills(user, rawAccountId, lists => {
      const skill: IdentitySkill = {
        id: payload.id ?? crypto.randomUUID(),
        name: payload.name,
        instructions: payload.instructions,
        // Every platform picked is the same as none: all of them, and blogs.
        platforms:
          payload.platforms.length === PLATFORM_IDS.length
            ? []
            : Array.from(new Set(payload.platforms)),
        contentTypes: Array.from(new Set(payload.contentTypes)),
        active: payload.active
      }
      const at = lists.identitySkills.findIndex(s => s.id === skill.id)
      if (payload.id && at === -1) {
        throw new SetupInputError('That skill was deleted. Reload the page.')
      }
      if (at === -1 && lists.identitySkills.length >= IDENTITY_SKILL_LIMITS.count) {
        throw new SetupInputError(
          `An identity can have ${IDENTITY_SKILL_LIMITS.count} skills. Delete one first.`
        )
      }
      const identitySkills =
        at === -1
          ? [...lists.identitySkills, skill]
          : lists.identitySkills.map(s => (s.id === skill.id ? skill : s))
      return { ...lists, identitySkills }
    })
  })
}

/** Switches one of the identity's own skills on or off. */
export async function setIdentitySkillActive(
  rawAccountId: string,
  rawId: string,
  active: boolean
) {
  const user = await requireUser()
  return setupAction(async () => {
    const id = parseSetupPayload(SkillIdSchema, rawId)
    return changeSkills(user, rawAccountId, lists => ({
      ...lists,
      identitySkills: lists.identitySkills.map(s =>
        s.id === id ? { ...s, active: Boolean(active) } : s
      )
    }))
  })
}

export async function deleteIdentitySkill(rawAccountId: string, rawId: string) {
  const user = await requireUser()
  return setupAction(async () => {
    const id = parseSetupPayload(SkillIdSchema, rawId)
    return changeSkills(user, rawAccountId, lists => ({
      ...lists,
      identitySkills: lists.identitySkills.filter(s => s.id !== id)
    }))
  })
}

/** Switches a shared skill off for this identity, or back on. */
export async function setSharedSkillEnabled(
  rawAccountId: string,
  rawSlug: string,
  enabled: boolean
) {
  const user = await requireUser()
  return setupAction(async () => {
    const slug = parseSetupPayload(SlugSchema, rawSlug)
    return changeSkills(user, rawAccountId, lists => ({
      ...lists,
      disabledSkills: enabled
        ? lists.disabledSkills.filter(s => s !== slug)
        : Array.from(new Set([...lists.disabledSkills, slug]))
    }))
  })
}
