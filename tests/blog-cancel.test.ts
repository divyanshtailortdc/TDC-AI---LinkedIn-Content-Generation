import assert from 'node:assert'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { abortActiveBlogGeneration, runBlogGeneration } from '../src/lib/ai/pipeline/blog-run'
import { EMPTY_USAGE } from '../src/lib/ai/usage'
import { BLOG_CANCELLED_ERROR, isBlogCancelled, type BlogBrief } from '../src/lib/blogs/types'
import { account, context } from './fixtures/generation'

const BRIEF: BlogBrief = {
  topic: 'Cancel flow test',
  primaryKeyword: 'cancel flow',
  secondaryKeywords: [],
  length: 'short',
  style: 'how_to',
  audience: { audienceId: null, note: '' },
  research: false,
  knowledge: false,
  faq: false,
  instructions: '',
  caseDetails: ''
}

describe('blog generation cancellation', () => {
  it('recognizes the cancelled error marker', () => {
    assert.strictEqual(isBlogCancelled(BLOG_CANCELLED_ERROR), true)
    assert.strictEqual(isBlogCancelled('Something failed'), false)
    assert.strictEqual(isBlogCancelled(null), false)
  })

  it('aborts an in-flight generation immediately via abortActiveBlogGeneration', async () => {
    const blogId = randomUUID()
    const claimedAt = new Date('2026-12-05T10:00:00Z')
    let observedAbort = false
    let wroteDraft = false

    const fakeRow = {
      id: blogId,
      accountId: randomUUID(),
      ideaId: null,
      goalId: null,
      kind: 'blog' as const,
      status: 'draft' as const,
      generationStatus: 'generating' as const,
      generationStage: null,
      generationError: null,
      generationStartedAt: claimedAt,
      generatedAt: null,
      brief: BRIEF,
      title: '',
      slug: '',
      metaTitle: '',
      metaDescription: '',
      primaryKeyword: '',
      keywords: [],
      searchIntent: '' as const,
      plan: null,
      featuredImage: null,
      verification: null,
      internalLinks: [],
      searchQuestions: [],
      images: [],
      content: { type: 'doc' as const, content: [] },
      faq: [],
      sources: [],
      wordCount: 0,
      checks: [],
      selfFlags: [],
      usage: {},
      model: null,
      lockVersion: 1,
      publishedUrl: null,
      publishedAt: null,
      publishedTo: null,
      shareToken: null,
      shareFaq: true,
      shareSources: true,
      createdAt: claimedAt,
      updatedAt: claimedAt
    }

    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => [fakeRow]
        })
      }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: () => [{ id: blogId }]
          })
        })
      }),
      transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          select: () => ({
            from: () => ({
              where: () => ({
                for: () => [{ ...fakeRow, generationStatus: 'failed', generationError: BLOG_CANCELLED_ERROR }]
              })
            })
          }),
          update: () => ({
            set: () => ({
              where: () => []
            })
          })
        }
        return fn(tx)
      }
    }

    const outcome = await runBlogGeneration(
      { blogId, claimedAt },
      {},
      {
        db: fakeDb as never,
        pollClaimMs: 0,
        loadContext: async () => ({
          ctx: context({ account: account({ id: fakeRow.accountId, name: 'Test' }) }),
          idea: null
        }),
        gatherLinks: async () => ({ candidates: [], related: [] }),
        gatherQuestions: async () => ({ questions: [], phrases: [], usage: EMPTY_USAGE }),
        planBlog: async (_input, options) => {
          assert.ok(options?.abortSignal)
          options.abortSignal.addEventListener('abort', () => {
            observedAbort = true
          })
          // Trigger cancellation while planning is in flight.
          assert.strictEqual(abortActiveBlogGeneration(blogId, claimedAt), true)
          assert.strictEqual(options.abortSignal.aborted, true)
          throw new Error('Aborted')
        },
        writeBlog: async () => {
          wroteDraft = true
          throw new Error('Should not write after cancel')
        },
        sleep: async () => {},
        // The run's time budget counts from claimedAt; a fixed clock keeps
        // planning in budget whatever day the test runs.
        now: () => claimedAt.getTime()
      }
    )

    assert.strictEqual(observedAbort, true)
    assert.strictEqual(wroteDraft, false)
    assert.strictEqual(outcome, 'lost')
    // Registry is cleaned up in finally.
    assert.strictEqual(abortActiveBlogGeneration(blogId, claimedAt), false)
  })
})
