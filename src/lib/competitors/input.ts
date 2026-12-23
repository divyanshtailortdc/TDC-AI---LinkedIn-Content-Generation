import { isPlatformId, PLATFORMS } from '@/lib/platforms'
import { z } from 'zod'
import { cleanProfileLink, cleanPublicUrl } from './plan'
import {
  COMPETITOR_NAME_MAX,
  COMPETITOR_NOTES_MAX,
  type CompetitorProfileLink
} from './types'

/**
 * Validation for the competitor form. Pure: the server actions call it, and
 * tests do too. Errors are CompetitorInputError, whose message is shown.
 */

export class CompetitorInputError extends Error {}

export const CompetitorPayloadSchema = z.object({
  name: z.string().max(COMPETITOR_NAME_MAX + 20),
  websiteUrl: z.string().max(2000).nullable().optional(),
  profiles: z
    .array(
      z.object({ platform: z.string().max(20), url: z.string().max(2000) })
    )
    .max(12),
  notes: z
    .string()
    .max(COMPETITOR_NOTES_MAX + 50)
    .optional()
})
export type CompetitorPayload = z.input<typeof CompetitorPayloadSchema>

export interface CleanCompetitor {
  name: string
  websiteUrl: string | null
  profiles: CompetitorProfileLink[]
  notes: string
}

export function cleanCompetitorPayload(raw: unknown): CleanCompetitor {
  const parsed = CompetitorPayloadSchema.safeParse(raw)
  if (!parsed.success) {
    throw new CompetitorInputError(
      parsed.error.issues[0]?.message || 'Invalid competitor.'
    )
  }
  const p = parsed.data
  const name = p.name.trim().replace(/\s+/g, ' ')
  if (!name) throw new CompetitorInputError('Enter the competitor’s name.')
  if (name.length > COMPETITOR_NAME_MAX) {
    throw new CompetitorInputError(
      `Keep the name under ${COMPETITOR_NAME_MAX} characters.`
    )
  }
  const notes = (p.notes ?? '').trim()
  if (notes.length > COMPETITOR_NOTES_MAX) {
    throw new CompetitorInputError(
      `Keep the notes under ${COMPETITOR_NOTES_MAX} characters.`
    )
  }

  let websiteUrl: string | null = null
  if (p.websiteUrl?.trim()) {
    try {
      websiteUrl = cleanPublicUrl(p.websiteUrl)
    } catch (e) {
      throw new CompetitorInputError(`Website: ${(e as Error).message}`)
    }
  }

  const profiles: CompetitorProfileLink[] = []
  for (const entry of p.profiles) {
    if (!entry.url.trim()) continue
    if (!isPlatformId(entry.platform)) {
      throw new CompetitorInputError('Pick a platform for each profile link.')
    }
    if (profiles.some(existing => existing.platform === entry.platform)) {
      throw new CompetitorInputError(
        `Add one ${PLATFORMS[entry.platform].name} profile per competitor.`
      )
    }
    try {
      profiles.push(cleanProfileLink(entry.platform, entry.url))
    } catch (e) {
      throw new CompetitorInputError((e as Error).message)
    }
  }

  if (!websiteUrl && profiles.length === 0) {
    throw new CompetitorInputError(
      'Add a website or at least one public profile link, so there is something to research.'
    )
  }
  return { name, websiteUrl, profiles, notes }
}
