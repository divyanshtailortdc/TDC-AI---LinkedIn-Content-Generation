import {
  postDraftsTable,
  postMediaTable,
  postRevisionsTable,
  postSlidesTable,
  postVideosTable,
  type PostDraft,
  type PostRevision
} from '@/db/schema'
import { formatOf } from '@/lib/formats'
import { resolveMediaFormat } from '@/lib/formats/media'
import { cleanSkillUses } from '@/lib/skill-library'
import { tidyPostText } from '@/lib/post-tidy'
import {
  MAX_PICKED_VERSIONS,
  versionList,
  type PostVersionSummary,
  type PostVersionText,
  type VersionMedia,
  type VersionSource
} from '@/lib/post-version-meta'
import { and, count, desc, eq, inArray, isNotNull, lte, max, sql } from 'drizzle-orm'
import type { DraftingDb } from '~/lib/ai/pipeline/drafting-claim'

/**
 * The versions of a post's text: Version 1, 2, 3…, each saved once and never
 * changed. The post row holds a copy of the one in use
 * (post_drafts.version_number), which is what is approved and published.
 *
 * An edit or a regenerate adds a new version and puts it in use; switching
 * puts an existing one back in use without adding any. Version 1 (or, on a
 * post from before versions could be switched, the text it held then) is
 * saved the first time the text changes, so the code that writes new posts
 * needs nothing from here.
 */

/** How a regenerate replaced the text: the whole of it, or one part. */
export type ReplacedBy = Extract<
  VersionSource,
  'regenerate' | 'regenerate_hook' | 'regenerate_body'
>

/** The text a version keeps. */
export type VersionText = Pick<
  PostDraft,
  | 'hook'
  | 'body'
  | 'cta'
  | 'firstComment'
  | 'hashtags'
  | 'payload'
  | 'charCount'
  | 'skillsUsed'
>

/** Whether `b` leaves `a`'s text as it is (fields `b` leaves out count as kept). */
export const sameText = (a: VersionText, b: Partial<VersionText>) =>
  a.hook === (b.hook ?? a.hook) &&
  a.body === (b.body ?? a.body) &&
  (a.cta ?? '') === (b.cta === undefined ? (a.cta ?? '') : (b.cta ?? '')) &&
  (a.firstComment ?? '') ===
    (b.firstComment === undefined ? (a.firstComment ?? '') : (b.firstComment ?? '')) &&
  (b.hashtags === undefined ||
    JSON.stringify(a.hashtags ?? []) === JSON.stringify(b.hashtags ?? [])) &&
  (b.payload === undefined ||
    JSON.stringify(a.payload ?? null) === JSON.stringify(b.payload ?? null))

/**
 * Locks the post's row for the rest of the transaction and returns it, so two
 * changes to one post are applied one after the other.
 */
export async function lockPost(
  tx: DraftingDb,
  draftId: string
): Promise<PostDraft | undefined> {
  const [row] = await tx
    .select()
    .from(postDraftsTable)
    .where(eq(postDraftsTable.id, draftId))
    .for('update')
  return row
}

const SOURCES: readonly VersionSource[] = [
  'generated',
  'user_edit',
  'regenerate',
  'regenerate_hook',
  'regenerate_body',
  'combined',
  'restore'
]
const asSource = (value: string | null): VersionSource | null =>
  SOURCES.find(s => s === value) ?? null

/** What the post goes out with now, recorded on a version as it is saved. */
async function mediaOf(tx: DraftingDb, post: PostDraft): Promise<VersionMedia> {
  const [[image], [video], [slides]] = await Promise.all([
    tx
      .select({ id: postMediaTable.id })
      .from(postMediaTable)
      .where(
        and(
          eq(postMediaTable.draftId, post.id),
          eq(postMediaTable.status, 'active'),
          isNotNull(postMediaTable.imageUrl)
        )
      )
      .limit(1),
    tx
      .select({ id: postVideosTable.id })
      .from(postVideosTable)
      .where(and(eq(postVideosTable.draftId, post.id), eq(postVideosTable.status, 'ready')))
      .orderBy(desc(postVideosTable.version))
      .limit(1),
    tx
      .select({ n: count() })
      .from(postSlidesTable)
      .where(eq(postSlidesTable.draftId, post.id))
  ])
  return {
    format: resolveMediaFormat(formatOf(post.formatId), post.mediaFormat, {
      image: Boolean(image)
    }),
    imageId: image?.id ?? null,
    videoId: video?.id ?? null,
    slideCount: slides?.n ?? 0
  }
}

const textOf = (post: VersionText) => ({
  hook: post.hook,
  body: post.body,
  cta: post.cta,
  firstComment: post.firstComment,
  hashtags: post.hashtags ?? [],
  payload: post.payload ?? null,
  charCount: post.charCount,
  skillsUsed: post.skillsUsed ?? null
})

/** The same words: hook, body and call to action, what a version is read for. */
const sameWords = (
  a: Pick<VersionText, 'hook' | 'body' | 'cta'>,
  b: Pick<VersionText, 'hook' | 'body' | 'cta'>
) => a.hook === b.hook && a.body === b.body && (a.cta ?? '') === (b.cta ?? '')

/**
 * Saves the version the post holds (from lockPost) as a row, unless it has
 * one, and returns the number it is saved under. Only a post's first
 * version, or the text a post from before versions held, can lack one; it
 * is saved as made when it was, so its time in the list stays.
 *
 * Its row holds the same words, as every change saves both together, but
 * for a post edited by the code before versions while a deploy ran the
 * migration that numbered them (0080): that code saved the text it replaced
 * under the number the migration had just given the post. The post's own
 * words are then saved after it, so they are not lost when replaced.
 */
export async function ensureVersionSaved(
  tx: DraftingDb,
  current: PostDraft
): Promise<number> {
  const [top] = await tx
    .select({
      number: postRevisionsTable.number,
      createdAt: postRevisionsTable.createdAt,
      hook: postRevisionsTable.hook,
      body: postRevisionsTable.body,
      cta: postRevisionsTable.cta
    })
    .from(postRevisionsTable)
    .where(
      and(
        eq(postRevisionsTable.draftId, current.id),
        lte(postRevisionsTable.number, current.versionNumber)
      )
    )
    .orderBy(desc(postRevisionsTable.number))
    .limit(1)
  if (top?.number === current.versionNumber) {
    if (sameWords(top, current)) return current.versionNumber
    const [last] = await tx
      .select({ number: max(postRevisionsTable.number) })
      .from(postRevisionsTable)
      .where(eq(postRevisionsTable.draftId, current.id))
    const number = Math.max(last?.number ?? 0, current.versionNumber) + 1
    await tx.insert(postRevisionsTable).values({
      draftId: current.id,
      number,
      // How it was made is on the row the old code saved before it.
      source: null,
      ...textOf(current),
      media: await mediaOf(tx, current)
    })
    return number
  }
  await tx.insert(postRevisionsTable).values({
    draftId: current.id,
    number: current.versionNumber,
    // Older posts: how it was made is on the version before it (see
    // describeVersions), so it is left unset here.
    source: top ? null : 'generated',
    ...textOf(current),
    media: await mediaOf(tx, current),
    createdAt: top?.createdAt ?? current.createdAt
  })
  return current.versionNumber
}

/** How a new version was made, as createVersion records it. */
export type NewVersionHow = {
  source: VersionSource
  instruction?: string | null
  /** The version it was made from; the one in use when left out. */
  basedOn?: number | null
  /** The versions it was combined from (Generate from versions). */
  fromVersions?: number[] | null
}

/**
 * Saves `next` as the post's newest version, made from the one it holds (or
 * from `basedOn`), and returns its number. The caller writes the same text
 * to the post row with that number, in the same transaction.
 */
export async function createVersion(
  tx: DraftingDb,
  current: PostDraft,
  next: VersionText,
  how: NewVersionHow
): Promise<number> {
  const savedAs = await ensureVersionSaved(tx, current)
  const [last] = await tx
    .select({ number: max(postRevisionsTable.number) })
    .from(postRevisionsTable)
    .where(eq(postRevisionsTable.draftId, current.id))
  const number = Math.max(last?.number ?? 0, savedAs) + 1
  await tx.insert(postRevisionsTable).values({
    draftId: current.id,
    number,
    source: how.source,
    basedOn: how.basedOn === undefined ? savedAs : how.basedOn,
    fromVersions: how.fromVersions?.length ? how.fromVersions : null,
    instruction: how.instruction?.trim() || null,
    ...textOf(next),
    media: await mediaOf(tx, current)
  })
  return number
}

/** One saved version of a post, by its number. */
export async function findVersion(
  database: DraftingDb,
  draftId: string,
  number: number
): Promise<PostRevision | undefined> {
  const [row] = await database
    .select()
    .from(postRevisionsTable)
    .where(
      and(eq(postRevisionsTable.draftId, draftId), eq(postRevisionsTable.number, number))
    )
  return row
}

/** The newest version number of each post. */
export function latestVersionsOf(database: DraftingDb, draftIds: string[]) {
  return database
    .select({ draftId: postRevisionsTable.draftId, latest: max(postRevisionsTable.number) })
    .from(postRevisionsTable)
    .where(inArray(postRevisionsTable.draftId, draftIds))
    .groupBy(postRevisionsTable.draftId)
}

/** At most this many versions are listed, newest first. */
const LIST_LIMIT = 300
/** How much of a version's hook and body a list shows. */
const PREVIEW_CHARS = 280

/**
 * A version's preview: its hook and body, or, for a video made from an
 * upload, whose script is kept in its caption with hook and body empty, the
 * caption's first paragraph and the rest. Without it every such version
 * listed as "(no opening line)".
 */
function previewOf(
  hook: string,
  body: string,
  caption: unknown
): { hook: string; bodyPreview: string } {
  if (hook.trim() || body.trim() || typeof caption !== 'string' || !caption.trim()) {
    return { hook, bodyPreview: body }
  }
  const [first = '', ...rest] = caption.trim().split(/\n\s*\n/)
  return {
    hook: first.slice(0, PREVIEW_CHARS),
    bodyPreview: rest.join('\n\n').slice(0, PREVIEW_CHARS)
  }
}

/**
 * Every version of a post, newest first, without their full text: the saved
 * ones, and the one it holds when that is not saved yet.
 */
export async function listVersions(
  database: DraftingDb,
  post: PostDraft
): Promise<PostVersionSummary[]> {
  const selected = await database
    .select({
      number: postRevisionsTable.number,
      source: postRevisionsTable.source,
      replacedBy: postRevisionsTable.replacedBy,
      instruction: postRevisionsTable.instruction,
      basedOn: postRevisionsTable.basedOn,
      fromVersions: postRevisionsTable.fromVersions,
      hook: sql<string>`left(${postRevisionsTable.hook}, ${PREVIEW_CHARS})`,
      bodyPreview: sql<string>`left(${postRevisionsTable.body}, ${PREVIEW_CHARS})`,
      caption: sql<string | null>`left(${postRevisionsTable.payload}->>'caption', ${PREVIEW_CHARS * 3})`,
      charCount: postRevisionsTable.charCount,
      createdAt: postRevisionsTable.createdAt
    })
    .from(postRevisionsTable)
    .where(eq(postRevisionsTable.draftId, post.id))
    .orderBy(desc(postRevisionsTable.number))
    .limit(LIST_LIMIT)
  const rows: VersionRow[] = selected.map(({ caption, ...row }) => ({
    ...row,
    ...previewOf(row.hook, row.bodyPreview, caption)
  }))
  rows.reverse()
  if (!rows.some(r => r.number === post.versionNumber)) {
    // Not saved yet: shown as ensureVersionSaved would save it.
    rows.push({
      number: post.versionNumber,
      source: rows.length === 0 ? 'generated' : null,
      replacedBy: null,
      instruction: null,
      basedOn: null,
      fromVersions: null,
      ...previewOf(
        post.hook.slice(0, PREVIEW_CHARS),
        post.body.slice(0, PREVIEW_CHARS),
        post.payload?.caption
      ),
      charCount: post.charCount,
      createdAt: post.createdAt
    })
    rows.sort((a, b) => a.number - b.number)
  }
  return describeVersions(rows, post.createdAt).reverse()
}

type VersionRow = {
  number: number
  source: string | null
  replacedBy: string | null
  instruction: string | null
  basedOn: number | null
  fromVersions: number[] | null
  hook: string
  bodyPreview: string
  charCount: number
  createdAt: Date
}

/**
 * How each version was made, oldest first. Rows from before versions could
 * be switched carry what replaced them, so theirs is on the row before:
 * that row's `replaced_by`, its instruction, and its time (when it was
 * replaced, i.e. when this one was made).
 */
function describeVersions(rows: VersionRow[], postCreatedAt: Date): PostVersionSummary[] {
  return rows.map((row, i) => {
    const prev = i > 0 ? rows[i - 1] : undefined
    if (row.source !== null) {
      return {
        number: row.number,
        source: asSource(row.source),
        instruction: row.instruction,
        basedOn: row.basedOn,
        fromVersions: row.fromVersions,
        hook: row.hook,
        bodyPreview: row.bodyPreview,
        charCount: row.charCount,
        createdAt: row.createdAt.toISOString()
      }
    }
    const olderPrev = prev && prev.source === null ? prev : undefined
    const source = olderPrev ? asSource(olderPrev.replacedBy) : prev ? null : 'generated'
    return {
      number: row.number,
      source,
      instruction: olderPrev?.instruction ?? null,
      basedOn: olderPrev && source !== 'restore' ? olderPrev.number : null,
      fromVersions: null,
      hook: row.hook,
      bodyPreview: row.bodyPreview,
      charCount: row.charCount,
      createdAt: (prev?.createdAt ?? postCreatedAt).toISOString()
    }
  })
}

/**
 * One version's full text, for the preview: its saved row, or the post's own
 * text when it is the version the post holds and is not saved yet.
 */
export async function loadVersionText(
  database: DraftingDb,
  post: PostDraft,
  number: number
): Promise<PostVersionText | null> {
  const row = await findVersion(database, post.id, number)
  const text = row ?? (number === post.versionNumber ? post : null)
  if (!text) return null
  return {
    number,
    hook: text.hook,
    body: text.body,
    cta: text.cta,
    firstComment: text.firstComment,
    hashtags: text.hashtags ?? [],
    payload: text.payload ?? null,
    charCount: text.charCount,
    skillsUsed: cleanSkillUses(text.skillsUsed)
  }
}

/**
 * The full text of the versions picked for Generate from versions, in the
 * order of their numbers, tidied as material for the new one (tidyPostText).
 * A version picked twice counts once. Throws when the pick is empty, too
 * long, or names a version the post does not have.
 */
export async function loadPickedVersions(
  database: DraftingDb,
  post: PostDraft,
  numbers: readonly number[]
): Promise<PostVersionText[]> {
  const picked = [...new Set(numbers)].sort((a, b) => a - b)
  if (picked.length === 0) throw new Error('Pick at least one version.')
  if (picked.length > MAX_PICKED_VERSIONS) {
    throw new Error(`Pick up to ${MAX_PICKED_VERSIONS} versions at a time.`)
  }
  const texts = await Promise.all(picked.map(n => loadVersionText(database, post, n)))
  const missing = picked.filter((_, i) => !texts[i])
  if (missing.length > 0) {
    throw new Error(`${versionList(missing)} no longer ${missing.length > 1 ? 'exist' : 'exists'}.`)
  }
  // Read as material, as the model's own posts are: a version edited by hand
  // often has its call to action and hashtags typed into the body. Every tag
  // is kept; the new version picks its own within the format's rules.
  const formatId = formatOf(post.formatId)
  return texts
    .filter((t): t is PostVersionText => t !== null)
    .map(t => tidyPostText(t, formatId, Number.POSITIVE_INFINITY))
}

/** Version numbers from a request: whole numbers from 1, or null if any is not. */
export function versionNumbersOf(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null
  return value.every(
    (n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1
  )
    ? value
    : null
}

/**
 * How a rewrite's new version is recorded: a regenerate of the version in
 * use, or Generate from versions (one picked version is a regenerate of it;
 * several are combined).
 */
export function rewriteHow(
  source: ReplacedBy,
  instruction: string | null | undefined,
  picked?: readonly { number: number }[]
): NewVersionHow {
  if (!picked?.length) return { source, instruction }
  if (picked.length === 1) {
    return { source: 'regenerate', instruction, basedOn: picked[0]!.number }
  }
  return {
    source: 'combined',
    instruction,
    basedOn: null,
    fromVersions: picked.map(v => v.number)
  }
}
