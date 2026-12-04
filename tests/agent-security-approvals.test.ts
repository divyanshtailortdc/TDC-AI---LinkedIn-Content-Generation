import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { after, before, describe, it } from 'node:test'
import type { UIMessage } from 'ai'
import { and, eq, like, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { db } from '../src/db'
import * as schema from '../src/db/schema'
import {
  consumeVerifiedApproval,
  recordApprovalDecisions,
  upsertPendingApprovals
} from '../src/lib/agent/approvals'
import {
  acquireTurnLock,
  AgentThreadNotFoundError,
  assertOwnedThreadForActor,
  createThreadForActor,
  getThreadWithMessagesForActor,
  listThreadsForActor,
  persistTurnOutcome,
  releaseTurnLock
} from '../src/lib/agent/threads'
import { spendCountersIn } from '../src/lib/ai/spend-ledger'
import { approveDraftForIdentity } from '../src/lib/services/posts'

const url =
  process.env.DATABASE_URL ??
  (fs.existsSync('.env')
    ? fs.readFileSync('.env', 'utf8').match(/^DATABASE_URL=["']?([^"'\n]+)/m)?.[1]
    : undefined)

const tag = `qa-agent-${Date.now().toString(36)}`

describe(
  'agent security, approval ledger, X limits, hybrid RAG schema & spend isolation',
  { skip: !url },
  () => {
    const client = postgres(url!, { max: 4, prepare: false })
    const database = drizzle(client, { schema })

    const ids = {
      userA: '',
      userB: '',
      accountA: '',
      accountA2: '',
      accountB: '',
      docA: '',
      docB: '',
      xDraftOver: ''
    }

    before(async () => {
      await database
        .delete(schema.authUsersTable)
        .where(like(schema.authUsersTable.email, 'qa-agent-%@example.test'))
      await database
        .delete(schema.accountsTable)
        .where(like(schema.accountsTable.handle, 'qa-agent-%'))

      const [uA] = await database
        .insert(schema.authUsersTable)
        .values({ name: 'QA Agent A', email: `${tag}-a@example.test` })
        .returning()
      const [uB] = await database
        .insert(schema.authUsersTable)
        .values({ name: 'QA Agent B', email: `${tag}-b@example.test` })
        .returning()
      ids.userA = uA!.id
      ids.userB = uB!.id

      const [a1] = await database
        .insert(schema.accountsTable)
        .values({
          userId: ids.userA,
          name: 'QA Brand A1',
          handle: `${tag}-a1`,
          headline: 'B2B DevTools'
        })
        .returning()
      const [a2] = await database
        .insert(schema.accountsTable)
        .values({
          userId: ids.userA,
          name: 'QA Brand A2',
          handle: `${tag}-a2`,
          headline: 'Second Persona'
        })
        .returning()
      const [b1] = await database
        .insert(schema.accountsTable)
        .values({
          userId: ids.userB,
          name: 'QA Brand B1',
          handle: `${tag}-b1`,
          headline: 'Other Tenant'
        })
        .returning()

      ids.accountA = a1!.id
      ids.accountA2 = a2!.id
      ids.accountB = b1!.id

      // Insert knowledge documents + chunks to test tsvector generated searchVector
      const [docA] = await database
        .insert(schema.knowledgeDocumentsTable)
        .values({
          accountId: ids.accountA,
          title: 'Tenant A Security Report',
          sourceType: 'note',
          content: 'Zero-trust benchmarks cut MTTR by 42% in multi-tenant Kubernetes.',
          contentHash: `hash-${tag}-a`
        })
        .returning()
      const [docB] = await database
        .insert(schema.knowledgeDocumentsTable)
        .values({
          accountId: ids.accountB,
          title: 'Tenant B Confidential Playbook',
          sourceType: 'note',
          content: 'Zero-trust proprietary secret phrase xylophone-nebula.',
          contentHash: `hash-${tag}-b`
        })
        .returning()
      ids.docA = docA!.id
      ids.docB = docB!.id

      const zeroVec = new Array<number>(schema.EMBEDDING_DIMENSIONS).fill(0)
      zeroVec[0] = 1
      await database.insert(schema.documentChunksTable).values([
        {
          documentId: ids.docA,
          accountId: ids.accountA,
          chunkIndex: 0,
          content: 'Zero-trust benchmarks cut MTTR by 42% in multi-tenant Kubernetes.',
          embedding: zeroVec,
          embeddingModel: 'openai/text-embedding-3-small'
        },
        {
          documentId: ids.docB,
          accountId: ids.accountB,
          chunkIndex: 0,
          content: 'Zero-trust proprietary secret phrase xylophone-nebula.',
          embedding: zeroVec,
          embeddingModel: 'openai/text-embedding-3-small'
        }
      ])

      const longXBody = 'x'.repeat(295)
      const [xDraft] = await database
        .insert(schema.postDraftsTable)
        .values({
          accountId: ids.accountA,
          platform: 'x',
          formatId: 'x.post',
          hook: longXBody.slice(0, 60),
          body: longXBody,
          originalHook: longXBody.slice(0, 60),
          originalBody: longXBody,
          charCount: longXBody.length,
          status: 'awaiting_review'
        })
        .returning()
      ids.xDraftOver = xDraft!.id
    })

    after(async () => {
      if (ids.userA || ids.userB) {
        await database
          .delete(schema.authUsersTable)
          .where(like(schema.authUsersTable.email, `${tag}-%@example.test`))
      }
      await database
        .delete(schema.accountsTable)
        .where(like(schema.accountsTable.handle, `${tag}-%`))
      await client.end()
      await db.$client.end()
    })

    it('enforces strict user and identity scoping and turn locking on threads', async () => {
      const thread = await createThreadForActor(
        ids.userA,
        ids.accountA,
        'Strategy check',
        database
      )

      const aThreads = await listThreadsForActor(
        ids.userA,
        ids.accountA,
        10,
        database
      )
      assert.ok(aThreads.some(t => t.id === thread.id))

      // Different identity owned by SAME user must not see thread
      const a2Threads = await listThreadsForActor(
        ids.userA,
        ids.accountA2,
        10,
        database
      )
      assert.equal(a2Threads.some(t => t.id === thread.id), false)

      await assert.rejects(
        () =>
          assertOwnedThreadForActor(thread.id, ids.userA, ids.accountA2, database),
        AgentThreadNotFoundError
      )
      await assert.rejects(
        () =>
          getThreadWithMessagesForActor(thread.id, ids.userB, ids.accountA, database),
        AgentThreadNotFoundError
      )

      // Concurrency turn lock is exclusive until released
      assert.equal(
        await acquireTurnLock(thread.id, ids.userA, ids.accountA, database),
        true
      )
      assert.equal(
        await acquireTurnLock(thread.id, ids.userA, ids.accountA, database),
        false
      )
      await releaseTurnLock(thread.id, ids.userA, ids.accountA, database)
      assert.equal(
        await acquireTurnLock(thread.id, ids.userA, ids.accountA, database),
        true
      )

      // Turn persistence stores user & assistant messages with loaded skills
      const u1: UIMessage = {
        id: 'client-msg-1',
        role: 'user',
        parts: [{ type: 'text', text: 'List goals please' }]
      }
      const a1: UIMessage = {
        id: randomUUID(),
        role: 'assistant',
        parts: [{ type: 'text', text: 'Here are your goals.' }]
      }
      await persistTurnOutcome(
        {
          threadId: thread.id,
          userId: ids.userA,
          accountId: ids.accountA,
          incomingMessages: [u1],
          responseMessage: a1,
          isContinuation: false,
          loadedSkills: ['content-strategy'],
          modelId: 'anthropic/claude-haiku-4-5',
          usage: { calls: 1, inputTokens: 100, outputTokens: 20 },
          currentTitle: 'Strategy check'
        },
        database
      )

      const loaded = await getThreadWithMessagesForActor(
        thread.id,
        ids.userA,
        ids.accountA,
        database
      )
      assert.equal(loaded.uiMessages.length, 2)
      assert.deepEqual(loaded.thread.loadedSkills, ['content-strategy'])
    })

    it('enforces critical approval ledger: cross-identity rejection, args tampering, single-use replay, and expiry', async () => {
      const thread = await createThreadForActor(
        ids.userA,
        ids.accountA,
        'Approval flow',
        database
      )
      const approvalId = `ap-${randomUUID()}`
      const toolCallId = `tc-${randomUUID()}`
      const payload = {
        draftId: ids.xDraftOver,
        mode: 'schedule',
        at: '2026-12-06T09:00:00Z'
      }

      await upsertPendingApprovals(
        {
          threadId: thread.id,
          userId: ids.userA,
          accountId: ids.accountA,
          parts: [
            {
              type: 'tool-publishOrSchedulePost',
              toolCallId,
              state: 'approval-requested',
              input: payload,
              approval: { id: approvalId }
            } as unknown as UIMessage['parts'][number]
          ]
        },
        database
      )

      // Cross-user or cross-identity decision must leave status pending
      const approvalMsg: UIMessage = {
        id: randomUUID(),
        role: 'assistant',
        parts: [
          {
            type: 'tool-publishOrSchedulePost',
            toolCallId,
            state: 'approval-responded',
            input: payload,
            approval: { id: approvalId, approved: true }
          } as unknown as UIMessage['parts'][number]
        ]
      }
      await recordApprovalDecisions(
        {
          threadId: thread.id,
          userId: ids.userB,
          accountId: ids.accountB,
          messages: [approvalMsg]
        },
        database
      )
      const stillPending = await consumeVerifiedApproval(
        {
          threadId: thread.id,
          userId: ids.userA,
          accountId: ids.accountA,
          toolCallId,
          toolName: 'publishOrSchedulePost',
          input: payload
        },
        database
      )
      assert.equal(stillPending.ok, false)
      if (!stillPending.ok) {
        assert.equal(stillPending.code, 'APPROVAL_NOT_APPROVED')
      }

      // Legitimate user on matching identity approves
      await recordApprovalDecisions(
        {
          threadId: thread.id,
          userId: ids.userA,
          accountId: ids.accountA,
          messages: [approvalMsg]
        },
        database
      )

      // Tampered payload rejected before execution
      const tampered = await consumeVerifiedApproval(
        {
          threadId: thread.id,
          userId: ids.userA,
          accountId: ids.accountA,
          toolCallId,
          toolName: 'publishOrSchedulePost',
          input: { ...payload, mode: 'now' }
        },
        database
      )
      assert.equal(tampered.ok, false)
      if (!tampered.ok) {
        assert.equal(tampered.code, 'APPROVAL_ARGS_MISMATCH')
      }

      // Cross-identity attempt rejected even with valid payload
      const wrongIdentity = await consumeVerifiedApproval(
        {
          threadId: thread.id,
          userId: ids.userA,
          accountId: ids.accountA2,
          toolCallId,
          toolName: 'publishOrSchedulePost',
          input: payload
        },
        database
      )
      assert.equal(wrongIdentity.ok, false)

      // Exact matching payload consumes once atomically
      const consumed = await consumeVerifiedApproval(
        {
          threadId: thread.id,
          userId: ids.userA,
          accountId: ids.accountA,
          toolCallId,
          toolName: 'publishOrSchedulePost',
          input: payload
        },
        database
      )
      assert.equal(consumed.ok, true)

      // Replay rejected
      const replay = await consumeVerifiedApproval(
        {
          threadId: thread.id,
          userId: ids.userA,
          accountId: ids.accountA,
          toolCallId,
          toolName: 'publishOrSchedulePost',
          input: payload
        },
        database
      )
      assert.equal(replay.ok, false)
      if (!replay.ok) {
        assert.equal(replay.code, 'APPROVAL_ALREADY_EXECUTED')
      }

      // Expired approval rejected
      const expiredCallId = `tc-exp-${randomUUID()}`
      const expiredApId = `ap-exp-${randomUUID()}`
      await upsertPendingApprovals(
        {
          threadId: thread.id,
          userId: ids.userA,
          accountId: ids.accountA,
          ttlMs: -5000,
          parts: [
            {
              type: 'tool-deleteGoal',
              toolCallId: expiredCallId,
              state: 'approval-requested',
              input: { goalId: randomUUID() },
              approval: { id: expiredApId }
            } as unknown as UIMessage['parts'][number]
          ]
        },
        database
      )
      await recordApprovalDecisions(
        {
          threadId: thread.id,
          userId: ids.userA,
          accountId: ids.accountA,
          messages: [
            {
              id: randomUUID(),
              role: 'assistant',
              parts: [
                {
                  type: 'tool-deleteGoal',
                  toolCallId: expiredCallId,
                  state: 'approval-responded',
                  input: { goalId: randomUUID() },
                  approval: { id: expiredApId, approved: true }
                } as unknown as UIMessage['parts'][number]
              ]
            }
          ]
        },
        database
      )
      const [expRow] = await database
        .select({ status: schema.agentApprovalsTable.status })
        .from(schema.agentApprovalsTable)
        .where(eq(schema.agentApprovalsTable.toolCallId, expiredCallId))
      assert.equal(expRow?.status, 'expired')
    })

    it('isolates lexical RAG search by accountId, enforces X 280-char block, and tracks agent AI spend', async () => {
      // Tenant A lexical query finds Tenant A chunk and never leaks Tenant B's secret
      const hits = await database
        .select({
          documentId: schema.documentChunksTable.documentId,
          content: schema.documentChunksTable.content
        })
        .from(schema.documentChunksTable)
        .where(
          and(
            eq(schema.documentChunksTable.accountId, ids.accountA),
            sql`${schema.documentChunksTable.searchVector} @@ websearch_to_tsquery('simple', 'Zero-trust OR xylophone-nebula')`
          )
        )
      assert.equal(hits.length, 1)
      assert.equal(hits[0]?.documentId, ids.docA)

      // approveDraftForIdentity (called by approvePost tool) rejects X post > 280 chars
      await assert.rejects(
        () => approveDraftForIdentity(ids.accountA, ids.xDraftOver),
        /280/
      )

      // ai_usage supports 'agent' spend source and credits the owning user
      await database.insert(schema.aiUsageTable).values({
        source: 'agent',
        stage: 'agent_chat',
        model: 'anthropic/claude-sonnet-4-5',
        userId: ids.userA,
        accountId: ids.accountA,
        calls: 1,
        inputTokens: 500,
        outputTokens: 120,
        totalTokens: 620,
        costUsd: '0.0125'
      })
      const counters = await spendCountersIn(database, {
        userId: ids.userA,
        accountId: ids.accountA
      })
      assert.ok((counters?.dayUsd ?? 0) >= 0.0125)
    })
  }
)
