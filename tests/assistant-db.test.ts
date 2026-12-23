import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import assert from 'node:assert'
import { randomUUID } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import postgres from 'postgres'
import type { UIMessage } from 'ai'
import * as schema from '../src/db/schema'

/**
 * Kavi's chat store and action log on a real database: the per-chat lock,
 * append-only messages, what a chat carries between turns, and the
 * agent_actions rows that make each tool call run once. Runs only when
 * DATABASE_URL is set in the environment (the local docker database, see
 * docker-compose); it never falls back to .env. Its rows hang off users
 * whose email starts with the test's tag, removed at the end.
 */
const url = process.env.DATABASE_URL
const tag = `qa-assistant-${Date.now().toString(36)}`

const text = (id: string, role: 'user' | 'assistant', words: string) =>
  ({ id, role, parts: [{ type: 'text', text: words }] }) as UIMessage

describe('Kavi on the database', { skip: !url }, () => {
  const client = postgres(url!, { max: 2, prepare: false, onnotice: () => {} })
  const database = drizzle(client, { schema })
  let chats: typeof import('../src/lib/assistant/chats')
  let actions: typeof import('../src/lib/assistant/actions')
  let owner = { userId: '', accountId: '' }
  let other = { userId: '', accountId: '' }

  let n = 0
  const newOwner = async () => {
    const name = `u${++n}`
    const [user] = await database
      .insert(schema.authUsersTable)
      .values({ name, email: `${tag}-${name}@example.com`, emailVerified: true })
      .returning()
    const [account] = await database
      .insert(schema.accountsTable)
      .values({
        userId: user!.id,
        name: 'QA',
        handle: `${tag}-${n}`,
        headline: 'QA',
        profileLinks: {}
      })
      .returning()
    return { userId: user!.id, accountId: account!.id }
  }

  before(async () => {
    // The app's own pool reads DATABASE_URL when it is first imported.
    process.env.DATABASE_URL = url
    chats = await import('../src/lib/assistant/chats')
    actions = await import('../src/lib/assistant/actions')
    owner = await newOwner()
    other = await newOwner()
  })

  after(async () => {
    await client`delete from auth_users where email like ${`${tag}-%`}`
    await client.end()
    await (globalThis as { conn?: { end: () => Promise<void> } }).conn?.end()
  })

  it('opens one turn at a time, and only for the chat’s owner', async () => {
    const chatId = randomUUID()
    const first = await chats.openTurn({ ...owner, chatId })
    assert.deepEqual(first, {
      status: 'open',
      chat: {
        summary: null,
        summaryUpToSeq: 0,
        loadedSkills: [],
        pickedIdeaIds: []
      }
    })
    assert.deepEqual(await chats.openTurn({ ...owner, chatId }), {
      status: 'busy'
    })
    assert.deepEqual(await chats.openTurn({ ...other, chatId }), {
      status: 'not-found'
    })
    assert.deepEqual(
      await chats.openTurn({ ...owner, chatId: 'not-a-uuid' }),
      { status: 'not-found' }
    )
    await chats.releaseTurn(chatId)
    assert.equal((await chats.openTurn({ ...owner, chatId })).status, 'open')

    // A lock left by a stopped server lets go once it has passed.
    await database
      .update(schema.agentThreadsTable)
      .set({ activeTurnLockUntil: new Date(Date.now() - 1000) })
      .where(eq(schema.agentThreadsTable.id, chatId))
    assert.equal((await chats.openTurn({ ...owner, chatId })).status, 'open')
  })

  it('adds messages, saves the answer and what the chat carries, and lets go', async () => {
    const chatId = randomUUID()
    await chats.openTurn({ ...owner, chatId })
    const question = text(randomUUID(), 'user', 'Write three posts')
    await chats.appendMessage({
      chatId,
      accountId: owner.accountId,
      seq: 0,
      message: question
    })
    const idea = randomUUID()
    const answerId = randomUUID()
    await chats.closeTurn({
      chatId,
      accountId: owner.accountId,
      answer: {
        message: text(answerId, 'assistant', 'Starting a run.'),
        isContinuation: false,
        seq: 1,
        model: 'mock'
      },
      loadedSkills: ['create-posts', 'create-posts'],
      pickedIdeaIds: [idea]
    })

    const loaded = await chats.loadTurnMessages(chatId, 0, 50)
    assert.equal(loaded.lastSeq, 1)
    assert.deepEqual(
      loaded.messages.map(m => [m.seq, m.message.id]),
      [
        [0, question.id],
        [1, answerId]
      ]
    )
    const [thread] = await database
      .select()
      .from(schema.agentThreadsTable)
      .where(eq(schema.agentThreadsTable.id, chatId))
    assert.equal(thread?.title, 'Write three posts')
    assert.equal(thread?.activeTurnLockUntil, null)

    // The next turn starts with what this one carried.
    const next = await chats.openTurn({ ...owner, chatId })
    assert.ok(next.status === 'open')
    assert.deepEqual(next.chat.loadedSkills, ['create-posts'])
    assert.deepEqual(next.chat.pickedIdeaIds, [idea])

    // A continuation updates the newest message instead of adding one.
    await chats.closeTurn({
      chatId,
      accountId: owner.accountId,
      answer: {
        message: text(answerId, 'assistant', 'The run is done.'),
        isContinuation: true,
        seq: 2,
        model: 'mock'
      },
      loadedSkills: ['create-posts'],
      pickedIdeaIds: [idea]
    })
    const after = await chats.loadTurnMessages(chatId, 0, 50)
    assert.equal(after.lastSeq, 1)
    assert.deepEqual(after.messages.at(-1)?.message.parts, [
      { type: 'text', text: 'The run is done.' }
    ])
    // Loaded from a later seq (after a summary), only the newer ones come.
    assert.deepEqual(
      (await chats.loadTurnMessages(chatId, 1, 50)).messages.map(m => m.seq),
      [1]
    )
  })

  it('keeps a summary only when no other was saved since', async () => {
    const chatId = randomUUID()
    await chats.openTurn({ ...owner, chatId })
    assert.equal(
      await chats.saveChatSummary({
        chatId,
        summary: 'Notes',
        fromSeq: 0,
        upToSeq: 10
      }),
      true
    )
    assert.equal(
      await chats.saveChatSummary({
        chatId,
        summary: 'Stale notes',
        fromSeq: 0,
        upToSeq: 8
      }),
      false
    )
    assert.deepEqual(
      await chats.chatSummaryState(owner.userId, owner.accountId, chatId),
      { summary: 'Notes', summaryUpToSeq: 10 }
    )
    assert.equal(
      await chats.chatSummaryState(other.userId, other.accountId, chatId),
      null
    )
  })

  it('records each tool call once per identity, with how it ended', async () => {
    const chatId = randomUUID()
    await chats.openTurn({ ...owner, chatId })
    const log = actions.databaseActionLog({ ...owner, threadId: chatId })
    const call = {
      toolName: 'approvePosts',
      toolCallId: `call-${tag}`,
      risk: 'critical' as const,
      input: { postIds: [randomUUID()] },
      approved: true,
      reason: 'choices:{"skip":[]}'
    }
    assert.deepEqual(await log.start(call), { ok: true })
    assert.deepEqual(await log.start(call), {
      ok: false,
      error: actions.ALREADY_RAN
    })
    await log.finish(call.toolCallId, { result: { approved: [] } })
    // Another identity's call with the same id is its own.
    const otherChat = randomUUID()
    await chats.openTurn({ ...other, chatId: otherChat })
    const otherLog = actions.databaseActionLog({
      ...other,
      threadId: otherChat
    })
    assert.deepEqual(await otherLog.start(call), { ok: true })

    await log.declined({
      toolName: 'publishPosts',
      toolCallId: `declined-${tag}`,
      risk: 'critical',
      input: {},
      reason: 'Next week'
    })
    const rows = await database
      .select()
      .from(schema.agentActionsTable)
      .where(eq(schema.agentActionsTable.accountId, owner.accountId))
    const byCall = new Map(rows.map(r => [r.toolCallId, r]))
    const approved = byCall.get(call.toolCallId)
    assert.equal(approved?.status, 'done')
    assert.equal(approved?.approved, true)
    assert.equal(approved?.reason, call.reason)
    assert.deepEqual(approved?.result, { approved: [] })
    assert.ok(approved?.finishedAt)
    const declined = byCall.get(`declined-${tag}`)
    assert.equal(declined?.status, 'declined')
    assert.equal(declined?.approved, false)
    assert.equal(declined?.reason, 'Next week')
  })

  it('finds the rewrites of a chat’s posts for the rewrite card', async () => {
    const chatId = randomUUID()
    await chats.openTurn({ ...owner, chatId })
    const log = actions.databaseActionLog({ ...owner, threadId: chatId })
    const [postA, postB, postC] = [randomUUID(), randomUUID(), randomUUID()]
    for (const [i, postId] of [postA, postB].entries())
      await log.start({
        toolName: 'revisePost',
        toolCallId: `rev-${i}-${tag}`,
        risk: 'write',
        input: { postId, instruction: 'Fix it' }
      })
    await log.finish(`rev-0-${tag}`, {
      result: { opening: 'New start', problems: [] }
    })
    await log.start({
      toolName: 'writePosts',
      toolCallId: `write-${tag}`,
      risk: 'write',
      input: { postId: postC }
    })
    const found = await actions.revisionActions({
      ...owner,
      threadId: chatId,
      postIds: [postA, postB, postC]
    })
    assert.equal(found.length, 2, 'only revisePost calls')
    const byPost = new Map(
      found.map(a => [(a.input as { postId: string }).postId, a])
    )
    assert.equal(byPost.get(postA)?.status, 'done')
    assert.equal(byPost.get(postB)?.status, 'running')
    // Another user, or another chat, sees none of them.
    assert.deepEqual(
      await actions.revisionActions({
        ...other,
        threadId: chatId,
        postIds: [postA]
      }),
      []
    )
    assert.deepEqual(
      await actions.revisionActions({
        ...owner,
        threadId: randomUUID(),
        postIds: [postA]
      }),
      []
    )
  })
})
