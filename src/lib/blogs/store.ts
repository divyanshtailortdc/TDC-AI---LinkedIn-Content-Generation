import { blogsTable, type Blog } from '@/db/schema'
import { isUuid } from '@/lib/ids'
import { and, eq, sql } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { addUsage, type CallUsage } from '~/lib/ai/usage'
import type { LintFinding } from '~/lib/lint/run-linter'
import type { BlogDb } from './claim'
import { DEFAULT_BLOG_DESTINATION, type BlogDestinationId } from './destinations'
import type { BlogDoc } from './doc'
import type { BlogEdit } from './input'
import type { BlogInclude } from './render'
import { findBlogRevision, lockBlog, saveBlogRevision } from './revisions'
import { isShareToken } from './share'
import {
  isGenerationStale,
  type BlogImage,
  type BlogSnapshot,
  type BlogSource,
  type BlogVerification,
  type FeaturedImage
} from './types'

/**
 * Changes to a blog made from its page: saves, section rewrites, restores,
 * publishing and deleting. Each acts only on the given identity's blog (any
 * other is "not found"), never while a generation runs, and keeps the text
 * it replaces as an earlier version. Saves and rewrites carry the
 * `lock_version` the page loaded, so a stale tab cannot overwrite newer text.
 */

export type SaveOutcome =
  | { ok: true; blog: Blog }
  | { ok: false; reason: 'not_found' | 'generating' | 'conflict' }

export async function findIdentityBlog(
  database: BlogDb,
  accountId: string,
  blogId: unknown
): Promise<Blog | undefined> {
  if (!isUuid(blogId)) return undefined
  const [row] = await database
    .select()
    .from(blogsTable)
    .where(and(eq(blogsTable.id, blogId), eq(blogsTable.accountId, accountId)))
    .limit(1)
  return row
}

/** The identity's blog, locked; undefined for any other. */
async function lockOwned(tx: BlogDb, accountId: string, blogId: string) {
  if (!isUuid(blogId)) return undefined
  const row = await lockBlog(tx, blogId)
  return row?.accountId === accountId ? row : undefined
}

/**
 * A generation still running (and not stale) owns the blog: no other change
 * is applied until it ends.
 */
const isRunning = (row: Blog, now: Date) =>
  row.generationStatus === 'generating' &&
  !isGenerationStale(row, now.getTime())

/**
 * A failed or stopped regeneration left the text as it was; changing the text
 * settles the blog as ready (a stopped run's claim no longer holds, so it can
 * never write over this change).
 */
const settled = (row: Blog) =>
  row.generationStatus === 'ready'
    ? {}
    : {
        generationStatus: 'ready' as const,
        generationStage: null,
        generationError: null
      }

export async function saveBlogEdit(
  database: BlogDb,
  input: {
    accountId: string
    blogId: string
    lockVersion: number
    edit: BlogEdit
    wordCount: number
    checks: LintFinding[]
    now?: Date
  }
): Promise<SaveOutcome> {
  const now = input.now ?? new Date()
  return database.transaction(async (tx): Promise<SaveOutcome> => {
    const row = await lockOwned(tx, input.accountId, input.blogId)
    if (!row) return { ok: false, reason: 'not_found' }
    if (isRunning(row, now)) return { ok: false, reason: 'generating' }
    if (row.lockVersion !== input.lockVersion)
      return { ok: false, reason: 'conflict' }
    await saveBlogRevision(tx, row, 'user_edit', { now })
    const { featuredAlt, featuredCaption, ...text } = input.edit
    const image = row.featuredImage
    const [blog] = await tx
      .update(blogsTable)
      .set({
        ...text,
        // The image's words are edited with the text; the image itself is not.
        ...(image?.status === 'ready' && {
          featuredImage: { ...image, alt: featuredAlt, caption: featuredCaption }
        }),
        ...(image?.status === 'failed' && {
          featuredImage: { ...image, alt: featuredAlt }
        }),
        wordCount: input.wordCount,
        checks: input.checks,
        ...settled(row),
        lockVersion: row.lockVersion + 1,
        updatedAt: now
      })
      .where(eq(blogsTable.id, row.id))
      .returning()
    return { ok: true, blog: blog! }
  })
}

export async function applySectionRewrite(
  database: BlogDb,
  input: {
    accountId: string
    blogId: string
    lockVersion: number
    content: BlogDoc
    sources: BlogSource[]
    wordCount: number
    checks: LintFinding[]
    usage: CallUsage
    instruction: string | null
    /** The citations as checked after the rewrite; absent leaves them. */
    verification?: BlogVerification | null
    now?: Date
  }
): Promise<SaveOutcome> {
  const now = input.now ?? new Date()
  return database.transaction(async (tx): Promise<SaveOutcome> => {
    const row = await lockOwned(tx, input.accountId, input.blogId)
    if (!row) return { ok: false, reason: 'not_found' }
    if (isRunning(row, now)) return { ok: false, reason: 'generating' }
    if (row.lockVersion !== input.lockVersion)
      return { ok: false, reason: 'conflict' }
    await saveBlogRevision(tx, row, 'section_rewrite', {
      instruction: input.instruction,
      now
    })
    const [blog] = await tx
      .update(blogsTable)
      .set({
        content: input.content,
        sources: input.sources,
        wordCount: input.wordCount,
        checks: input.checks,
        ...(input.verification !== undefined && {
          verification: input.verification
        }),
        usage: addUsage(row.usage, input.usage),
        ...settled(row),
        lockVersion: row.lockVersion + 1,
        updatedAt: now
      })
      .where(eq(blogsTable.id, row.id))
      .returning()
    return { ok: true, blog: blog! }
  })
}

/** Puts an earlier version back, keeping the text it replaces as a version too. */
export async function restoreBlogRevision(
  database: BlogDb,
  input: {
    accountId: string
    blogId: string
    revisionId: string
    checksFor: (snapshot: BlogSnapshot) => LintFinding[]
    now?: Date
  }
): Promise<SaveOutcome | { ok: false; reason: 'version_not_found' }> {
  const now = input.now ?? new Date()
  return database.transaction(
    async (
      tx
    ): Promise<SaveOutcome | { ok: false; reason: 'version_not_found' }> => {
      const row = await lockOwned(tx, input.accountId, input.blogId)
      if (!row) return { ok: false, reason: 'not_found' }
      if (isRunning(row, now)) return { ok: false, reason: 'generating' }
      const revision = await findBlogRevision(tx, row.id, input.revisionId)
      if (!revision) return { ok: false, reason: 'version_not_found' }
      await saveBlogRevision(tx, row, 'restore', { now })
      const snapshot = revision.snapshot
      const [blog] = await tx
        .update(blogsTable)
        .set({
          title: snapshot.title,
          slug: snapshot.slug,
          metaTitle: snapshot.metaTitle,
          metaDescription: snapshot.metaDescription,
          primaryKeyword: snapshot.primaryKeyword,
          keywords: snapshot.keywords,
          // Versions saved before these existed leave them as they are.
          ...(snapshot.searchIntent !== undefined && {
            searchIntent: snapshot.searchIntent
          }),
          ...(snapshot.featuredImage !== undefined && {
            featuredImage: snapshot.featuredImage
          }),
          content: snapshot.content,
          faq: snapshot.faq,
          wordCount: snapshot.wordCount,
          checks: input.checksFor(snapshot),
          ...settled(row),
          lockVersion: row.lockVersion + 1,
          updatedAt: now
        })
        .where(eq(blogsTable.id, row.id))
        .returning()
      return { ok: true, blog: blog! }
    }
  )
}

/**
 * Sets the blog's featured image (a new one, a failed attempt, or none),
 * keeping the one it replaces as a version so Restore can bring it back. The
 * text is untouched, but the lock version moves on: an editor that saves
 * after this reloads first rather than losing the image's alt text.
 */
export async function setFeaturedImage(
  database: BlogDb,
  input: {
    accountId: string
    blogId: string
    image: FeaturedImage | null
    usage?: CallUsage
    now?: Date
  }
): Promise<SaveOutcome> {
  const now = input.now ?? new Date()
  return database.transaction(async (tx): Promise<SaveOutcome> => {
    const row = await lockOwned(tx, input.accountId, input.blogId)
    if (!row) return { ok: false, reason: 'not_found' }
    if (isRunning(row, now)) return { ok: false, reason: 'generating' }
    if (row.featuredImage?.status === 'ready') {
      await saveBlogRevision(tx, row, 'image', { now })
    }
    const [blog] = await tx
      .update(blogsTable)
      .set({
        featuredImage: input.image,
        ...(input.usage && { usage: addUsage(row.usage, input.usage) }),
        lockVersion: row.lockVersion + 1,
        updatedAt: now
      })
      .where(eq(blogsTable.id, row.id))
      .returning()
    return { ok: true, blog: blog! }
  })
}

/**
 * Puts a new section picture in place of one the text shows: the picture is
 * added to the blog's list, the node keeps its alt text and caption and
 * names the new picture, and the text it replaces is kept as a version. A
 * picture the text no longer shows is refused as a conflict.
 */
export async function replaceSectionImage(
  database: BlogDb,
  input: {
    accountId: string
    blogId: string
    /** The picture the text shows now. */
    imageId: string
    image: BlogImage
    /**
     * New alt text and caption for the node (an upload shows something
     * else); absent: the node keeps its own.
     */
    text?: { alt: string; caption: string }
    usage?: CallUsage
    now?: Date
  }
): Promise<SaveOutcome> {
  const now = input.now ?? new Date()
  return database.transaction(async (tx): Promise<SaveOutcome> => {
    const row = await lockOwned(tx, input.accountId, input.blogId)
    if (!row) return { ok: false, reason: 'not_found' }
    if (isRunning(row, now)) return { ok: false, reason: 'generating' }
    let found = false
    const content: BlogDoc = {
      type: 'doc',
      content: row.content.content.map(block => {
        if (block.type !== 'image' || block.attrs.imageId !== input.imageId) return block
        found = true
        return { ...block, attrs: { ...block.attrs, ...input.text, imageId: input.image.id } }
      })
    }
    if (!found) return { ok: false, reason: 'conflict' }
    await saveBlogRevision(tx, row, 'image', { now })
    const [blog] = await tx
      .update(blogsTable)
      .set({
        content,
        images: [...(row.images ?? []), input.image],
        ...(input.usage && { usage: addUsage(row.usage, input.usage) }),
        lockVersion: row.lockVersion + 1,
        updatedAt: now
      })
      .where(eq(blogsTable.id, row.id))
      .returning()
    return { ok: true, blog: blog! }
  })
}

/**
 * Records a check of the blog's sources: the verdicts and the checks they
 * change. The text is untouched, so the lock version stays and no version
 * is kept; a check of an older lock version is refused.
 */
/**
 * Adds a picture the author uploaded to the blog's list, for the editor to
 * place in its unsaved text: the text, and so the lock version, stay as they
 * are (the next save keeps the picture because the list now has it). Not
 * while a generation runs: its save rewrites the text.
 */
export async function addSectionImage(
  database: BlogDb,
  input: {
    accountId: string
    blogId: string
    image: BlogImage
    usage?: CallUsage
    now?: Date
  }
): Promise<SaveOutcome> {
  const now = input.now ?? new Date()
  return database.transaction(async (tx): Promise<SaveOutcome> => {
    const row = await lockOwned(tx, input.accountId, input.blogId)
    if (!row) return { ok: false, reason: 'not_found' }
    if (isRunning(row, now)) return { ok: false, reason: 'generating' }
    const [blog] = await tx
      .update(blogsTable)
      .set({
        images: [...(row.images ?? []), input.image],
        ...(input.usage && { usage: addUsage(row.usage, input.usage) }),
        updatedAt: now
      })
      .where(eq(blogsTable.id, row.id))
      .returning()
    return { ok: true, blog: blog! }
  })
}

export async function setBlogVerification(
  database: BlogDb,
  input: {
    accountId: string
    blogId: string
    lockVersion: number
    verification: BlogVerification
    checks: LintFinding[]
    usage: CallUsage
    now?: Date
  }
): Promise<SaveOutcome> {
  const now = input.now ?? new Date()
  return database.transaction(async (tx): Promise<SaveOutcome> => {
    const row = await lockOwned(tx, input.accountId, input.blogId)
    if (!row) return { ok: false, reason: 'not_found' }
    if (isRunning(row, now)) return { ok: false, reason: 'generating' }
    if (row.lockVersion !== input.lockVersion)
      return { ok: false, reason: 'conflict' }
    const [blog] = await tx
      .update(blogsTable)
      .set({
        verification: input.verification,
        checks: input.checks,
        usage: addUsage(row.usage, input.usage),
        updatedAt: now
      })
      .where(eq(blogsTable.id, row.id))
      .returning()
    return { ok: true, blog: blog! }
  })
}

/**
 * Marks the blog published, with where it went (a CMS destination, the
 * identity's own website when not said), its live page and when it went out
 * (now when not said), or back to a draft, which clears all three. Its text
 * is untouched, so an open editor's lock version stays valid. Marking by hand
 * and a future CMS integration both record a publication through here
 * (src/lib/blogs/destinations.ts).
 */
export async function setBlogPublished(
  database: BlogDb,
  input: {
    accountId: string
    blogId: string
    published: boolean
    url: string | null
    destination?: BlogDestinationId | null
    publishedAt?: Date | null
    now?: Date
  }
): Promise<SaveOutcome> {
  if (!isUuid(input.blogId)) return { ok: false, reason: 'not_found' }
  const now = input.now ?? new Date()
  const [blog] = await database
    .update(blogsTable)
    .set(
      input.published
        ? {
            status: 'published',
            publishedTo: input.destination ?? DEFAULT_BLOG_DESTINATION,
            publishedUrl: input.url,
            publishedAt: input.publishedAt ?? now,
            updatedAt: now
          }
        : {
            status: 'draft',
            publishedTo: null,
            publishedUrl: null,
            publishedAt: null,
            updatedAt: now
          }
    )
    .where(
      and(
        eq(blogsTable.id, input.blogId),
        eq(blogsTable.accountId, input.accountId)
      )
    )
    .returning()
  return blog ? { ok: true, blog } : { ok: false, reason: 'not_found' }
}

/** A blog's public link and what it shows after the body. */
export type BlogShareState = {
  shareToken: string | null
  shareInclude: BlogInclude
}

/**
 * Turns the blog's public link on or off, and sets whether it shows the FAQ
 * and the References; whatever is not given stays as it is. On keeps the
 * link it already has, so a second tab never breaks a link the first one
 * copied; off stops it working for everyone, and turning it on again makes
 * a new one. Its text, lock version and last-changed time are untouched:
 * sharing is not an edit. Null when the blog is not the identity's.
 */
export async function setBlogShareLink(
  database: BlogDb,
  input: {
    accountId: string
    blogId: string
    shared?: boolean
    include?: Partial<BlogInclude>
  }
): Promise<BlogShareState | null> {
  if (!isUuid(input.blogId)) return null
  const owned = and(
    eq(blogsTable.id, input.blogId),
    eq(blogsTable.accountId, input.accountId)
  )
  const columns = {
    shareToken: blogsTable.shareToken,
    shareFaq: blogsTable.shareFaq,
    shareSources: blogsTable.shareSources
  }
  const changes = {
    ...(input.shared !== undefined && {
      shareToken: input.shared
        ? sql`coalesce(${blogsTable.shareToken}, ${randomBytes(24).toString('base64url')})`
        : null
    }),
    ...(input.include?.faq !== undefined && { shareFaq: input.include.faq }),
    ...(input.include?.sources !== undefined && {
      shareSources: input.include.sources
    })
  }
  const [row] =
    Object.keys(changes).length > 0
      ? await database.update(blogsTable).set(changes).where(owned).returning(columns)
      : await database.select(columns).from(blogsTable).where(owned).limit(1)
  return row
    ? {
        shareToken: row.shareToken,
        shareInclude: { faq: row.shareFaq, sources: row.shareSources }
      }
    : null
}

/** The blog a public link opens; null when none is shared under it. */
export async function findSharedBlog(
  database: BlogDb,
  token: string
): Promise<Blog | null> {
  if (!isShareToken(token)) return null
  const [blog] = await database
    .select()
    .from(blogsTable)
    .where(eq(blogsTable.shareToken, token))
    .limit(1)
  return blog ?? null
}

export async function deleteIdentityBlog(
  database: BlogDb,
  accountId: string,
  blogId: string
): Promise<boolean> {
  if (!isUuid(blogId)) return false
  const rows = await database
    .delete(blogsTable)
    .where(and(eq(blogsTable.id, blogId), eq(blogsTable.accountId, accountId)))
    .returning({ id: blogsTable.id })
  return rows.length > 0
}

/**
 * The author's reference links and websites on a blog's brief, changed for
 * a new version. Called while that version's generation claim is held, so
 * the run reads them and no other change races it.
 */
export async function setBlogAuthorSources(
  database: BlogDb,
  input: {
    accountId: string
    blogId: string
    referenceLinks: string[]
    sourceSites: string[]
  }
): Promise<void> {
  await database
    .update(blogsTable)
    .set({
      brief: sql`${blogsTable.brief} || ${JSON.stringify({
        referenceLinks: input.referenceLinks,
        sourceSites: input.sourceSites
      })}::jsonb`
    })
    .where(
      and(eq(blogsTable.id, input.blogId), eq(blogsTable.accountId, input.accountId))
    )
}
