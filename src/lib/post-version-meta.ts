/**
 * The numbered versions of a post's text (Version 1, 2, 3…), as the post page
 * and the database describe them. Safe for the browser: no server imports.
 * The server side is src/lib/post-revisions.ts.
 */

import type { SkillUse } from './skill-library/types'

/**
 * How a version was made. 'restore' only describes versions from before
 * versions could be switched, when putting an old text back made a copy.
 */
export type VersionSource =
  | 'generated'
  | 'user_edit'
  | 'regenerate'
  | 'regenerate_hook'
  | 'regenerate_body'
  | 'combined'
  | 'restore'

/**
 * What went out with the post when a version was made. Media is shared by
 * every version of a post: this records it, switching versions does not
 * bring it back.
 */
export type VersionMedia = {
  format: 'text' | 'image' | 'carousel' | 'video'
  /** The active post_media row, when the post had an image. */
  imageId: string | null
  /** The newest ready post_videos row, when it had a video. */
  videoId: string | null
  slideCount: number
}

/** One version in the post page's version list (no full text). */
export type PostVersionSummary = {
  number: number
  source: VersionSource | null
  instruction: string | null
  /** The version it was made from, when known. */
  basedOn: number | null
  /** The versions combined to write it (Generate from versions). */
  fromVersions: number[] | null
  /** The opening line, for the list. */
  hook: string
  /** The start of the body, for previews. */
  bodyPreview: string
  charCount: number
  createdAt: string
}

/** One version's full text, shown in the preview when picked. */
export type PostVersionText = {
  number: number
  hook: string
  body: string
  cta: string | null
  firstComment: string | null
  hashtags: string[]
  payload: Record<string, unknown> | null
  charCount: number
  skillsUsed: SkillUse[] | null
}

/** A short line on how a version was made, for the version list. */
export function versionOriginLabel(
  version: Pick<PostVersionSummary, 'source' | 'instruction' | 'basedOn' | 'fromVersions'>
): string {
  const from = version.basedOn ? ` from Version ${version.basedOn}` : ''
  const asked = version.instruction?.trim()
    ? `: “${version.instruction.trim()}”`
    : ''
  switch (version.source) {
    case 'generated':
      return 'First draft'
    case 'user_edit':
      return `Edited${from}`
    case 'regenerate':
      return `Regenerated${from}${asked}`
    case 'regenerate_hook':
      return `New hook${from}${asked}`
    case 'regenerate_body':
      return `New body${from}${asked}`
    case 'combined':
      return `Combined from ${versionList(version.fromVersions ?? [])}${asked}`
    case 'restore':
      return 'Restored an earlier version'
    default:
      return 'Earlier version'
  }
}

/** "Version 2", "Versions 1 and 3", "Versions 1, 2 and 4". */
export function versionList(numbers: readonly number[]): string {
  const sorted = [...numbers].sort((a, b) => a - b)
  if (sorted.length <= 1) return `Version ${sorted[0] ?? ''}`.trim()
  return `Versions ${sorted.slice(0, -1).join(', ')} and ${sorted[sorted.length - 1]}`
}

/** How many versions one Generate from versions may combine. */
export const MAX_PICKED_VERSIONS = 5
