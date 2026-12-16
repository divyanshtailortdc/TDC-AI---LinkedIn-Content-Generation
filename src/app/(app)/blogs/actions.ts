'use server'

import { randomUUID } from 'node:crypto'
import { db } from '@/db'
import { audiencesTable, goalsTable, ideasTable, type Blog } from '@/db/schema'
import { isAICapable } from '@/lib/ai'
import {
  cancelBlogGeneration as cancelClaimedBlog,
  claimBlogGeneration,
  createClaimedBlog,
  type BlogClaim
} from '@/lib/blogs/claim'
import { blogWordCount, docImages, docSections } from '@/lib/blogs/doc'
import { sameEntries } from '@/lib/blogs/author-sources'
import {
  parseAuthorSources,
  parseCreateInput,
  parseInstruction,
  parsePublishInput,
  parseSaveInput
} from '@/lib/blogs/input'
import { findBlogRevision, listBlogRevisions } from '@/lib/blogs/revisions'
import { makeFeaturedImage, makeSupportingImage } from '@/lib/blogs/featured-image'
import { keepKnownPictures } from '@/lib/blogs/pictures'
import type { BlogInclude } from '@/lib/blogs/render'
import { FEATURED_IMAGE_DEPS } from '@/lib/blogs/featured-image-deps'
import {
  formInput,
  hasFormPictures,
  readFormPictures,
  storeFormPictures
} from '@/lib/blogs/form-pictures'
import {
  deleteIdentityBlog,
  findIdentityBlog,
  restoreBlogRevision,
  saveBlogEdit,
  setBlogAuthorSources,
  setBlogPublished as setPublished,
  setBlogShareLink,
  setFeaturedImage,
  type BlogShareState,
  replaceSectionImage
} from '@/lib/blogs/store'
import {
  isGenerationStale,
  type BlogContent,
  type BlogGenerationStage,
  type BlogGenerationStatus,
  type BlogReplacedBy,
  type BlogSnapshot
} from '@/lib/blogs/types'
import { DEFAULT_BRAND_THEME } from '@/lib/brand/theme'
import {
  deleteBlogImages,
  deleteStoredImages,
  loadImageDataUrl
} from '@/lib/media/image-store'
import { requireIdentityId } from '@/lib/identity'
import { requireUser } from '@/lib/session'
import { and, eq } from 'drizzle-orm'
import { after } from 'next/server'
import { loadBrandTheme, loadGenerationContext } from '~/lib/ai/context'
import { cleanSkillChoice } from '~/lib/skill-library'
import {
  abortActiveBlogGeneration,
  blogChecksFor,
  checkExtrasOf,
  blogContentOf,
  checkBlogSourcesNow,
  featuredImageView,
  rewriteBlogSectionNow,
  runBlogGeneration
} from '~/lib/ai/pipeline/blog-run'
import { withAiSpend } from '~/lib/ai/spend'
import { editorBlogOf, type BlogEditorBlog } from './blogs-data'

/**
 * The actions behind the Blogs & Articles pages. Each takes the signed-in
 * user from the session and acts only on the active identity's blogs: any
 * other blog is "not found". Generations run after the response (`after`),
 * charged to the identity under 'blogs'; the page follows them with
 * fetchBlogStatus.
 */

type Failure = { success: false; error: string }

const NOT_AI = 'AI is not set up: add ANTHROPIC_API_KEY or AI_GATEWAY_API_KEY.'
const NOT_FOUND =
  'This blog was not found. It may have been deleted, or belong to another identity.'
const GENERATING =
  'This blog is being written. Wait for it to finish, then try again.'
const CONFLICT =
  'This blog changed in another tab or by a regeneration. Reload to see it.'

const fail = (error: unknown, fallback: string): Failure => ({
  success: false,
  error: error instanceof Error && error.message ? error.message : fallback
})

const reasonError = (reason: string) =>
  reason === 'generating'
    ? GENERATING
    : reason === 'conflict'
      ? CONFLICT
      : reason === 'version_not_found'
        ? 'That version no longer exists.'
        : NOT_FOUND

/** Writes the claimed generation after the response, kept alive until it ends. */
function startGeneration(
  accountId: string,
  claim: BlogClaim,
  options: {
    instruction?: string | null
    researchAgain?: boolean
    newImage?: boolean
    linksChanged?: boolean
  } = {}
) {
  after(() =>
    withAiSpend({ source: 'blogs', accountId }, () =>
      runBlogGeneration(claim, options)
    ).catch(err =>
      console.error(`Blog ${claim.blogId} generation failed:`, err)
    )
  )
}

/** Checks a version of the blog's text against the identity's settings. */
async function checkerFor(blog: Blog) {
  const ctx = await loadGenerationContext(blog.accountId, {
    goalIds: blog.goalId ? [blog.goalId] : [],
    lintOnly: true
  })
  const brief = { ...blog.brief, caseDetails: blog.brief.caseDetails ?? '' }
  return (text: BlogContent) => blogChecksFor(ctx, text, brief, checkExtrasOf(blog))
}

/** An earlier version as the checks read it: its image as the page shows it. */
const snapshotContent = (blog: Blog, snapshot: BlogSnapshot): BlogContent => ({
  ...blogContentOf(blog),
  ...snapshot,
  searchIntent: snapshot.searchIntent ?? blog.searchIntent ?? '',
  featuredImage:
    snapshot.featuredImage === undefined
      ? featuredImageView(blog.featuredImage)
      : featuredImageView(snapshot.featuredImage),
  verification: blog.verification ?? null
})

/**
 * Starts a blog from the New blog form; answers with its id at once. The
 * form comes as an object, or as FormData when it carries the author's own
 * pictures (src/lib/blogs/form-pictures.ts), which the blog starts with.
 */
export async function createBlog(
  raw: unknown
): Promise<{ success: true; id: string } | Failure> {
  await requireUser()
  try {
    const form = raw instanceof FormData ? raw : null
    const parsed = parseCreateInput(form ? formInput(form) : raw)
    if (!parsed.ok) return { success: false, error: parsed.error }
    if (!isAICapable) return { success: false, error: NOT_AI }
    const uploaded = form ? await readFormPictures(form) : null
    const accountId = await requireIdentityId()
    const { requestId, kind, ideaId, goalId, brief, skillIds } = parsed.value

    if (ideaId) {
      const [idea] = await db
        .select({ id: ideasTable.id })
        .from(ideasTable)
        .where(
          and(eq(ideasTable.id, ideaId), eq(ideasTable.accountId, accountId))
        )
        .limit(1)
      if (!idea) return { success: false, error: 'That idea was not found.' }
    }
    if (goalId) {
      const [goal] = await db
        .select({ id: goalsTable.id })
        .from(goalsTable)
        .where(
          and(eq(goalsTable.id, goalId), eq(goalsTable.accountId, accountId))
        )
        .limit(1)
      if (!goal) return { success: false, error: 'That goal was not found.' }
    }
    const audienceId = brief.audience.audienceId
    if (audienceId) {
      const [audience] = await db
        .select({ id: audiencesTable.id })
        .from(audiencesTable)
        .where(
          and(
            eq(audiencesTable.id, audienceId),
            eq(audiencesTable.accountId, accountId)
          )
        )
        .limit(1)
      if (!audience)
        return { success: false, error: 'That audience was not found.' }
    }

    const own = hasFormPictures(uploaded) ? await storeFormPictures(requestId, uploaded) : null
    const created = await createClaimedBlog(db, {
      id: requestId,
      accountId,
      ideaId,
      goalId,
      kind,
      brief,
      featuredImage: own?.featuredImage ?? null,
      images: own?.images ?? [],
      skillIds
    })
    // A resent form made its blog the first time: these copies are not needed.
    if (own && created.outcome !== 'created') after(() => deleteStoredImages(own.stored))
    if (created.outcome === 'taken') {
      return { success: false, error: 'Reload the page and try again.' }
    }
    if (created.outcome === 'exists')
      return { success: true, id: created.blogId }
    startGeneration(accountId, created.claim)
    return { success: true, id: created.claim.blogId }
  } catch (err) {
    return fail(err, 'The blog could not be started.')
  }
}

/** Where a generation stands, for a page following it. */
export async function fetchBlogStatus(blogId: string): Promise<
  | {
      success: true
      status: BlogGenerationStatus
      stage: BlogGenerationStage | null
      error: string | null
      stale: boolean
    }
  | Failure
> {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const blog = await findIdentityBlog(db, accountId, blogId)
    if (!blog) return { success: false, error: NOT_FOUND }
    return {
      success: true,
      status: blog.generationStatus,
      stage: blog.generationStage ?? null,
      error: blog.generationError,
      stale: isGenerationStale(blog)
    }
  } catch (err) {
    return fail(err, 'Could not check the blog.')
  }
}

/** Starts a failed or stopped generation again. */
export async function retryBlogGeneration(
  blogId: string
): Promise<{ success: true } | Failure> {
  await requireUser()
  try {
    if (!isAICapable) return { success: false, error: NOT_AI }
    const accountId = await requireIdentityId()
    const blog = await findIdentityBlog(db, accountId, blogId)
    if (!blog) return { success: false, error: NOT_FOUND }
    if (blog.generationStatus === 'ready') {
      return {
        success: false,
        error: 'This blog is written. Use Regenerate for a new version.'
      }
    }
    const claim = await claimBlogGeneration(db, { accountId, blogId: blog.id })
    if (!claim) return { success: false, error: GENERATING }
    startGeneration(accountId, claim)
    return { success: true }
  } catch (err) {
    return fail(err, 'The blog could not be started again.')
  }
}

/** Stops an active generation and aborts any in-flight model or image calls. */
export async function cancelBlogGeneration(
  blogId: string
): Promise<{ success: true } | Failure> {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const blog = await findIdentityBlog(db, accountId, blogId)
    if (!blog) return { success: false, error: NOT_FOUND }
    if (blog.generationStatus !== 'generating') {
      return {
        success: false,
        error: 'This generation is no longer running.'
      }
    }
    const { cancelled, claimedAt } = await cancelClaimedBlog(db, {
      accountId,
      blogId: blog.id
    })
    if (!cancelled) {
      return {
        success: false,
        error: 'This generation is no longer running.'
      }
    }
    abortActiveBlogGeneration(blog.id, claimedAt)
    return { success: true }
  } catch (err) {
    return fail(err, 'Could not stop the generation.')
  }
}

/**
 * Writes a new version of the whole blog, with what the user asked for.
 * Reference links or websites sent with it replace the brief's: changed
 * links are read again, changed websites mean researching again.
 */
export async function regenerateBlog(
  blogId: string,
  raw: {
    instruction?: unknown
    researchAgain?: unknown
    newImage?: unknown
    referenceLinks?: unknown
    sourceSites?: unknown
    /**
     * The skills ticked in Regenerate (SkillChoice), saved on the blog for
     * this and later writings. Absent or null keeps the blog's own.
     */
    skillIds?: unknown
  }
): Promise<{ success: true } | Failure> {
  await requireUser()
  try {
    const parsed = parseInstruction(raw?.instruction)
    if (!parsed.ok) return { success: false, error: parsed.error }
    const chosen = parseAuthorSources({
      referenceLinks: raw?.referenceLinks,
      sourceSites: raw?.sourceSites
    })
    if (!chosen.ok) return { success: false, error: chosen.error }
    if (!isAICapable) return { success: false, error: NOT_AI }
    const accountId = await requireIdentityId()
    const before = await findIdentityBlog(db, accountId, blogId)
    if (!before) return { success: false, error: NOT_FOUND }
    const links = chosen.referenceLinks ?? before.brief.referenceLinks ?? []
    const sites = chosen.sourceSites ?? before.brief.sourceSites ?? []
    const linksChanged = !sameEntries(links, before.brief.referenceLinks ?? [])
    const sitesChanged = !sameEntries(sites, before.brief.sourceSites ?? [])
    const running =
      before.generationStatus === 'generating' && !isGenerationStale(before)
    if (running) return { success: false, error: GENERATING }
    // Saved before the claim, which the run reads them after.
    if (linksChanged || sitesChanged) {
      await setBlogAuthorSources(db, {
        accountId,
        blogId: before.id,
        referenceLinks: links,
        sourceSites: sites
      })
    }
    const claim = await claimBlogGeneration(db, {
      accountId,
      blogId,
      ...(Array.isArray(raw?.skillIds) && { skillIds: cleanSkillChoice(raw.skillIds) })
    })
    if (!claim) {
      const blog = await findIdentityBlog(db, accountId, blogId)
      return { success: false, error: blog ? GENERATING : NOT_FOUND }
    }
    startGeneration(accountId, claim, {
      instruction: parsed.instruction,
      researchAgain:
        raw?.researchAgain === true || (sitesChanged && before.brief.research),
      newImage: raw?.newImage === true,
      linksChanged
    })
    return { success: true }
  } catch (err) {
    return fail(err, 'The new version could not be started.')
  }
}

export async function saveBlog(
  blogId: string,
  raw: unknown
): Promise<
  { success: true; blog: BlogEditorBlog } | (Failure & { conflict?: true })
> {
  await requireUser()
  try {
    const parsed = parseSaveInput(raw)
    if (!parsed.ok) return { success: false, error: parsed.error }
    const accountId = await requireIdentityId()
    const blog = await findIdentityBlog(db, accountId, blogId)
    if (!blog) return { success: false, error: NOT_FOUND }
    const { lockVersion } = parsed
    // The editor can only hold pictures the blog has; any other is left out.
    const edit = {
      ...parsed.edit,
      content: keepKnownPictures(
        parsed.edit.content,
        (blog.images ?? []).map(image => image.id)
      )
    }
    const check = await checkerFor(blog)
    const image = featuredImageView(blog.featuredImage)
    const checks = check({
      ...blogContentOf(blog),
      ...edit,
      featuredImage: image
        ? { ...image, alt: edit.featuredAlt, caption: edit.featuredCaption }
        : null
    })
    const outcome = await saveBlogEdit(db, {
      accountId,
      blogId: blog.id,
      lockVersion,
      edit,
      wordCount: blogWordCount(edit.content, edit.faq),
      checks
    })
    if (!outcome.ok) {
      return outcome.reason === 'conflict'
        ? { success: false, error: CONFLICT, conflict: true }
        : { success: false, error: reasonError(outcome.reason) }
    }
    return { success: true, blog: await editorBlogOf(outcome.blog) }
  } catch (err) {
    return fail(err, 'The blog could not be saved.')
  }
}

/** Writes one section again while the user waits. */
export async function rewriteBlogSection(
  blogId: string,
  raw: { sectionIndex?: unknown; instruction?: unknown; lockVersion?: unknown }
): Promise<
  { success: true; blog: BlogEditorBlog } | (Failure & { conflict?: true })
> {
  await requireUser()
  try {
    const parsed = parseInstruction(raw?.instruction)
    if (!parsed.ok) return { success: false, error: parsed.error }
    const sectionIndex = Number(raw?.sectionIndex)
    const lockVersion = Number(raw?.lockVersion)
    if (!Number.isInteger(sectionIndex) || !Number.isInteger(lockVersion)) {
      return { success: false, error: 'Reload the page and try again.' }
    }
    if (!isAICapable) return { success: false, error: NOT_AI }
    const accountId = await requireIdentityId()
    const result = await withAiSpend({ source: 'blogs', accountId }, () =>
      rewriteBlogSectionNow({
        accountId,
        blogId,
        sectionIndex,
        instruction: parsed.instruction,
        lockVersion
      })
    )
    if (!result.ok) {
      if ('error' in result) return { success: false, error: result.error }
      return result.reason === 'conflict'
        ? { success: false, error: CONFLICT, conflict: true }
        : { success: false, error: reasonError(result.reason) }
    }
    return { success: true, blog: await editorBlogOf(result.blog) }
  } catch (err) {
    return fail(err, 'The section could not be rewritten.')
  }
}

export type BlogVersionItem = {
  id: string
  number: number
  replacedBy: BlogReplacedBy
  instruction: string | null
  title: string
  wordCount: number
  createdAt: string
}

/** The blog's earlier versions, newest first, without their text. */
export async function loadBlogVersions(
  blogId: string
): Promise<{ success: true; versions: BlogVersionItem[] } | Failure> {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const blog = await findIdentityBlog(db, accountId, blogId)
    if (!blog) return { success: false, error: NOT_FOUND }
    const rows = await listBlogRevisions(db, blog.id)
    return {
      success: true,
      versions: rows.map(row => ({
        id: row.id,
        number: row.number,
        replacedBy: row.replacedBy,
        instruction: row.instruction,
        title: row.snapshot.title,
        wordCount: row.snapshot.wordCount,
        createdAt: row.createdAt.toISOString()
      }))
    }
  } catch (err) {
    return fail(err, 'Could not load earlier versions.')
  }
}

/** One earlier version's text, to preview before restoring it. */
export async function loadBlogVersion(
  blogId: string,
  revisionId: string
): Promise<{ success: true; snapshot: BlogSnapshot } | Failure> {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const blog = await findIdentityBlog(db, accountId, blogId)
    if (!blog) return { success: false, error: NOT_FOUND }
    const revision = await findBlogRevision(db, blog.id, revisionId)
    if (!revision)
      return { success: false, error: 'That version no longer exists.' }
    return { success: true, snapshot: revision.snapshot }
  } catch (err) {
    return fail(err, 'Could not load that version.')
  }
}

export async function restoreBlogVersion(
  blogId: string,
  revisionId: string
): Promise<{ success: true; blog: BlogEditorBlog } | Failure> {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const blog = await findIdentityBlog(db, accountId, blogId)
    if (!blog) return { success: false, error: NOT_FOUND }
    const check = await checkerFor(blog)
    const outcome = await restoreBlogRevision(db, {
      accountId,
      blogId: blog.id,
      revisionId,
      checksFor: snapshot => check(snapshotContent(blog, snapshot))
    })
    if (!outcome.ok)
      return { success: false, error: reasonError(outcome.reason) }
    return { success: true, blog: await editorBlogOf(outcome.blog) }
  } catch (err) {
    return fail(err, 'The version could not be restored.')
  }
}

/** Marks the blog published (with where, optionally) or back to a draft. */
export async function setBlogPublished(
  blogId: string,
  raw: unknown
): Promise<{ success: true; blog: BlogEditorBlog } | Failure> {
  await requireUser()
  try {
    const parsed = parsePublishInput(raw)
    if (!parsed.ok) return { success: false, error: parsed.error }
    const accountId = await requireIdentityId()
    const outcome = await setPublished(db, {
      accountId,
      blogId,
      published: parsed.published,
      url: parsed.url,
      destination: parsed.destination,
      publishedAt: parsed.publishedAt
    })
    if (!outcome.ok)
      return { success: false, error: reasonError(outcome.reason) }
    return { success: true, blog: await editorBlogOf(outcome.blog) }
  } catch (err) {
    return fail(err, 'Could not change whether it is published.')
  }
}

/**
 * Turns the blog's public link on (keeping the one it has) or off, and sets
 * whether it shows the FAQ and the References; what is not given stays.
 * Returns the token (null when it is off) and what the link shows.
 */
export async function setBlogSharing(
  blogId: string,
  change: { shared?: boolean; include?: Partial<BlogInclude> }
): Promise<({ success: true } & BlogShareState) | Failure> {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const flag = (value: unknown) =>
      typeof value === 'boolean' ? value : undefined
    const result = await setBlogShareLink(db, {
      accountId,
      blogId,
      shared: flag(change?.shared),
      include: {
        faq: flag(change?.include?.faq),
        sources: flag(change?.include?.sources)
      }
    })
    if (!result) return { success: false, error: NOT_FOUND }
    return { success: true, ...result }
  } catch (err) {
    return fail(err, 'Could not change the share link.')
  }
}

export async function deleteBlog(
  blogId: string
): Promise<{ success: true } | Failure> {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const deleted = await deleteIdentityBlog(db, accountId, blogId)
    if (!deleted) return { success: false, error: NOT_FOUND }
    // Its stored images go with it; a leftover costs storage, not correctness.
    after(() => deleteBlogImages(blogId))
    return { success: true }
  } catch (err) {
    return fail(err, 'The blog could not be deleted.')
  }
}

/** Making the image again runs while the user waits, under the function limit. */
const IMAGE_ACTION_TIMEOUT_MS = 150_000

/**
 * Makes the featured image again (with what the author asks for, if
 * anything) while the user waits, keeping the one it replaces as a version.
 */
export async function remakeFeaturedImage(
  blogId: string,
  raw: { direction?: unknown }
): Promise<{ success: true; blog: BlogEditorBlog } | Failure> {
  await requireUser()
  try {
    const parsed = parseInstruction(raw?.direction)
    if (!parsed.ok) return { success: false, error: parsed.error }
    if (!isAICapable) return { success: false, error: NOT_AI }
    const accountId = await requireIdentityId()
    const blog = await findIdentityBlog(db, accountId, blogId)
    if (!blog) return { success: false, error: NOT_FOUND }
    if (blog.generationStatus === 'generating' && !isGenerationStale(blog)) {
      return { success: false, error: GENERATING }
    }
    const current = blog.featuredImage
    // The author's own picture is being replaced: its words describe it, not the new one.
    const own = current?.status === 'ready' && current.origin === 'upload'
    const theme = await loadBrandTheme(accountId).catch(() => DEFAULT_BRAND_THEME)
    const made = await withAiSpend({ source: 'blogs', accountId }, () =>
      makeFeaturedImage(
        {
          blogId: blog.id,
          title: blog.title || blog.brief.topic,
          concept:
            blog.plan?.featuredImage.concept ||
            `An editorial picture about ${blog.brief.topic}`,
          alt: own
            ? blog.plan?.featuredImage.alt || blog.title
            : current?.alt || blog.plan?.featuredImage.alt || blog.title,
          style: blog.plan?.featuredImage.style ?? 'photo',
          theme,
          direction: parsed.instruction ?? undefined,
          abortSignal: AbortSignal.timeout(IMAGE_ACTION_TIMEOUT_MS)
        },
        FEATURED_IMAGE_DEPS
      )
    )
    if (made.image.status !== 'ready') {
      return { success: false, error: made.image.error }
    }
    const outcome = await setFeaturedImage(db, {
      accountId,
      blogId: blog.id,
      image: {
        ...made.image,
        caption: own
          ? (blog.plan?.featuredImage.caption ?? '')
          : current?.status === 'ready'
            ? current.caption
            : ''
      },
      usage: made.usage
    })
    if (!outcome.ok)
      return { success: false, error: reasonError(outcome.reason) }
    return { success: true, blog: await editorBlogOf(outcome.blog) }
  } catch (err) {
    return fail(err, 'The image could not be made.')
  }
}

/**
 * Makes one section picture again from what it was meant to show (with what
 * the author asks for, if anything) while the user waits. The text keeps its
 * alt text and caption; the earlier picture stays among the versions.
 */
export async function remakeSectionImage(
  blogId: string,
  raw: { imageId?: unknown; direction?: unknown }
): Promise<{ success: true; blog: BlogEditorBlog } | Failure> {
  await requireUser()
  try {
    const parsed = parseInstruction(raw?.direction)
    if (!parsed.ok) return { success: false, error: parsed.error }
    if (!isAICapable) return { success: false, error: NOT_AI }
    const imageId = typeof raw?.imageId === 'string' ? raw.imageId : ''
    const accountId = await requireIdentityId()
    const blog = await findIdentityBlog(db, accountId, blogId)
    if (!blog) return { success: false, error: NOT_FOUND }
    if (blog.generationStatus === 'generating' && !isGenerationStale(blog)) {
      return { success: false, error: GENERATING }
    }
    const current = (blog.images ?? []).find(image => image.id === imageId)
    const node = docImages(blog.content).find(n => n.attrs.imageId === imageId)
    if (!current || !node) {
      return { success: false, error: 'That picture is not in the text any more. Reload to see it as it is.' }
    }
    const section = docSections(blog.content).find(s =>
      s.blocks.some(block => block.type === 'image' && block.attrs.imageId === imageId)
    )
    const planned = blog.plan?.supportingImages?.find(p => p.concept === current.concept)
    const theme = await loadBrandTheme(accountId).catch(() => DEFAULT_BRAND_THEME)
    const made = await withAiSpend({ source: 'blogs', accountId }, () =>
      makeSupportingImage(
        {
          blogId: blog.id,
          title: blog.title || blog.brief.topic,
          section: section?.heading ?? '',
          // An uploaded picture nothing was written about has neither: its section says what fits.
          concept: current.concept || node.attrs.alt || section?.heading || blog.brief.topic,
          alt: node.attrs.alt,
          caption: node.attrs.caption,
          style: planned?.style ?? blog.plan?.featuredImage.style ?? 'photo',
          theme,
          look: blog.plan?.imageDirection || undefined,
          direction: parsed.instruction ?? undefined,
          abortSignal: AbortSignal.timeout(IMAGE_ACTION_TIMEOUT_MS)
        },
        { ...FEATURED_IMAGE_DEPS, newId: () => randomUUID() }
      )
    )
    if (!made.image) return { success: false, error: made.error ?? 'The picture could not be made.' }
    const outcome = await replaceSectionImage(db, {
      accountId,
      blogId: blog.id,
      imageId,
      image: made.image,
      usage: made.usage
    })
    if (!outcome.ok)
      return { success: false, error: reasonError(outcome.reason) }
    return { success: true, blog: await editorBlogOf(outcome.blog) }
  } catch (err) {
    return fail(err, 'The picture could not be made.')
  }
}

/** Takes the featured image off; it stays among the versions. */
export async function removeFeaturedImage(
  blogId: string
): Promise<{ success: true; blog: BlogEditorBlog } | Failure> {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const outcome = await setFeaturedImage(db, { accountId, blogId, image: null })
    if (!outcome.ok)
      return { success: false, error: reasonError(outcome.reason) }
    return { success: true, blog: await editorBlogOf(outcome.blog) }
  } catch (err) {
    return fail(err, 'The image could not be removed.')
  }
}

/** The featured image's bytes as a data URL, for an export that embeds it. */
export async function featuredImageData(
  blogId: string
): Promise<{ success: true; dataUrl: string | null } | Failure> {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const blog = await findIdentityBlog(db, accountId, blogId)
    if (!blog) return { success: false, error: NOT_FOUND }
    const image = blog.featuredImage
    return {
      success: true,
      dataUrl: image?.status === 'ready' ? await loadImageDataUrl(image.src) : null
    }
  } catch (err) {
    return fail(err, 'The image could not be loaded.')
  }
}

/**
 * The section pictures the saved text shows, each as a data URL by id, for
 * exports that carry the pictures (a page, formatted copy, picture files).
 * A picture that cannot be loaded is left out.
 */
export async function sectionImagesData(
  blogId: string
): Promise<{ success: true; images: Record<string, string> } | Failure> {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const blog = await findIdentityBlog(db, accountId, blogId)
    if (!blog) return { success: false, error: NOT_FOUND }
    const shown = new Set(docImages(blog.content).map(node => node.attrs.imageId))
    const loaded = await Promise.all(
      (blog.images ?? [])
        .filter(image => shown.has(image.id))
        .map(async image => [image.id, await loadImageDataUrl(image.src).catch(() => null)] as const)
    )
    return {
      success: true,
      images: Object.fromEntries(loaded.flatMap(([id, url]) => (url ? [[id, url]] : [])))
    }
  } catch (err) {
    return fail(err, 'The pictures could not be loaded.')
  }
}

/**
 * Checks the saved blog's citations again (after the author edited it):
 * each linked sentence against its source, recorded without changing text.
 */
export async function checkBlogSources(
  blogId: string,
  raw: { lockVersion?: unknown }
): Promise<
  { success: true; blog: BlogEditorBlog } | (Failure & { conflict?: true })
> {
  await requireUser()
  try {
    const lockVersion = Number(raw?.lockVersion)
    if (!Number.isInteger(lockVersion)) {
      return { success: false, error: 'Reload the page and try again.' }
    }
    if (!isAICapable) return { success: false, error: NOT_AI }
    const accountId = await requireIdentityId()
    const result = await withAiSpend({ source: 'blogs', accountId }, () =>
      checkBlogSourcesNow({ accountId, blogId, lockVersion })
    )
    if (!result.ok) {
      if ('error' in result) return { success: false, error: result.error }
      return result.reason === 'conflict'
        ? { success: false, error: CONFLICT, conflict: true }
        : { success: false, error: reasonError(result.reason) }
    }
    return { success: true, blog: await editorBlogOf(result.blog) }
  } catch (err) {
    return fail(err, 'The sources could not be checked.')
  }
}
