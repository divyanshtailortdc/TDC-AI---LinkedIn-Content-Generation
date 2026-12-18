import assert from 'node:assert'
import fs from 'node:fs'
import { after, before, describe, it } from 'node:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import { eq } from 'drizzle-orm'
import postgres from 'postgres'
import * as schema from '../src/db/schema'
import {
  createVersion,
  ensureVersionSaved,
  findVersion,
  listVersions,
  lockPost,
  sameText
} from '../src/lib/post-revisions'

// Runs against the local development database; every row it makes is removed.
const url =
  process.env.DATABASE_URL ??
  fs.readFileSync('.env', 'utf8').match(/^DATABASE_URL=["']?([^"'\n]+)/m)?.[1]
const handle = `qa-rev-${Date.now().toString(36)}`

describe('versions of a post', { skip: !url }, () => {
  const client = postgres(url!, { max: 4, prepare: false })
  const database = drizzle(client, { schema })
  let accountId = ''

  const newPost = async (formatId = 'linkedin.post') => {
    const [post] = await database
      .insert(schema.postDraftsTable)
      .values({
        accountId,
        hook: 'First hook',
        body: 'First body',
        originalHook: 'First hook',
        originalBody: 'First body',
        cta: 'First ask?',
        formatId
      })
      .returning()
    return post!
  }

  const reload = async (draftId: string) =>
    (await database.query.postDraftsTable.findFirst({
      where: eq(schema.postDraftsTable.id, draftId)
    }))!

  /** What an edit does: a new version, put in use. False when nothing changed. */
  const edit = (draftId: string, hook: string, body: string) =>
    database.transaction(async tx => {
      const current = (await lockPost(tx, draftId))!
      if (sameText(current, { hook, body })) return false
      const versionNumber = await createVersion(
        tx,
        current,
        { ...current, hook, body },
        { source: 'user_edit' }
      )
      await tx
        .update(schema.postDraftsTable)
        .set({ hook, body, versionNumber })
        .where(eq(schema.postDraftsTable.id, draftId))
      return true
    })

  /** What switching does: the post holds that version's text, none added. */
  const switchTo = (draftId: string, number: number) =>
    database.transaction(async tx => {
      const current = (await lockPost(tx, draftId))!
      const version = (await findVersion(tx, draftId, number))!
      await ensureVersionSaved(tx, current)
      await tx
        .update(schema.postDraftsTable)
        .set({ hook: version.hook, body: version.body, versionNumber: number })
        .where(eq(schema.postDraftsTable.id, draftId))
    })

  before(async () => {
    await client`delete from accounts where handle like 'qa-rev-%'`
    const [account] = await database
      .insert(schema.accountsTable)
      .values({ name: 'QA Revisions', accountType: 'personal', handle, headline: 'QA' })
      .returning()
    accountId = account!.id
  })
  after(async () => {
    await client`delete from accounts where handle like 'qa-rev-%'`
    await client.end()
  })

  it('numbers every version from 1, newest first, the newest in use', async () => {
    const post = await newPost()
    assert.strictEqual(await edit(post.id, 'Second hook', 'Second body'), true)
    assert.strictEqual(await edit(post.id, 'Third hook', 'Third body'), true)

    const after = await reload(post.id)
    assert.strictEqual(after.versionNumber, 3)
    const versions = await listVersions(database, after)
    assert.deepStrictEqual(
      versions.map(v => [v.number, v.hook, v.source, v.basedOn]),
      [
        [3, 'Third hook', 'user_edit', 2],
        [2, 'Second hook', 'user_edit', 1],
        [1, 'First hook', 'generated', null]
      ]
    )
    assert.strictEqual((await findVersion(database, post.id, 1))!.cta, 'First ask?')
  })

  it('lists an unchanged post as Version 1 without saving anything', async () => {
    const post = await newPost()
    assert.strictEqual(await edit(post.id, 'First hook', 'First body'), false)
    const versions = await listVersions(database, await reload(post.id))
    assert.deepStrictEqual(versions.map(v => [v.number, v.source]), [[1, 'generated']])
    assert.strictEqual(await findVersion(database, post.id, 1), undefined)
  })

  it('switches to an earlier version without adding or changing any', async () => {
    const post = await newPost()
    await edit(post.id, 'Second hook', 'Second body')
    await edit(post.id, 'Third hook', 'Third body')
    await switchTo(post.id, 1)

    const switched = await reload(post.id)
    assert.strictEqual(switched.versionNumber, 1)
    assert.strictEqual(switched.hook, 'First hook')
    assert.deepStrictEqual(
      (await listVersions(database, switched)).map(v => [v.number, v.hook]),
      [
        [3, 'Third hook'],
        [2, 'Second hook'],
        [1, 'First hook']
      ]
    )

    // An edit of Version 1, in use, is Version 4, made from 1.
    await edit(post.id, 'Fourth hook', 'Fourth body')
    const edited = await reload(post.id)
    assert.strictEqual(edited.versionNumber, 4)
    const [newest] = await listVersions(database, edited)
    assert.deepStrictEqual([newest!.number, newest!.basedOn], [4, 1])
    assert.strictEqual((await findVersion(database, post.id, 3))!.hook, 'Third hook')
  })

  it('numbers two concurrent edits one after the other', async () => {
    const post = await newPost()
    const results = await Promise.all([
      edit(post.id, 'A hook', 'A body'),
      edit(post.id, 'B hook', 'B body')
    ])
    assert.deepStrictEqual(results, [true, true])
    const numbers = (await listVersions(database, await reload(post.id))).map(v => v.number)
    assert.deepStrictEqual(numbers, [3, 2, 1])
  })

  it('reads a post from before versions: earlier texts, then the one it holds', async () => {
    const post = await newPost()
    // As saved then: each row is the text replaced, and what replaced it.
    await database.insert(schema.postRevisionsTable).values([
      { draftId: post.id, number: 1, replacedBy: 'user_edit', hook: 'Old 1', body: 'b' },
      {
        draftId: post.id,
        number: 2,
        replacedBy: 'regenerate',
        instruction: 'Shorter',
        hook: 'Old 2',
        body: 'b'
      }
    ])
    await database
      .update(schema.postDraftsTable)
      .set({ versionNumber: 3 })
      .where(eq(schema.postDraftsTable.id, post.id))

    const versions = await listVersions(database, await reload(post.id))
    assert.deepStrictEqual(
      versions.map(v => [v.number, v.source, v.instruction, v.basedOn]),
      [
        [3, 'regenerate', 'Shorter', 2],
        [2, 'user_edit', null, 1],
        [1, 'generated', null, null]
      ]
    )
    // Saving the text it holds keeps that reading.
    await edit(post.id, 'New hook', 'New body')
    const [, three] = await listVersions(database, await reload(post.id))
    assert.deepStrictEqual([three!.number, three!.source, three!.instruction], [3, 'regenerate', 'Shorter'])
  })

  it('finds a version only through its own post', async () => {
    const one = await newPost()
    const other = await newPost('x.post')
    await edit(one.id, 'Changed', 'Changed body')
    assert.ok(await findVersion(database, one.id, 2))
    assert.strictEqual(await findVersion(database, other.id, 2), undefined)
  })

  it('is removed with its post', async () => {
    const post = await newPost()
    await edit(post.id, 'Changed', 'Changed body')
    await database.delete(schema.postDraftsTable).where(eq(schema.postDraftsTable.id, post.id))
    assert.strictEqual(await findVersion(database, post.id, 1), undefined)
  })
})
