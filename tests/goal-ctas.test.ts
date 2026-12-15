import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  describeCta,
  describeGoalLink,
  renderGoalBlock,
  renderGoalsBlock,
  snapshotGoal,
  withIdeaGoal
} from '../src/lib/ai/context-blocks'
import { collectLinkSources } from '../src/lib/ai/skills/post-drafting/guard'
import * as draftingPrompt from '../src/lib/ai/skills/post-drafting/prompt'
import {
  cleanGoalCtas,
  goalActionText,
  goalCtasOf,
  goalLinksOf,
  MAX_GOAL_CTAS
} from '../src/lib/goal-ctas'
import { GoalPayloadSchema } from '../src/lib/setup-payloads'
import { account, context, goal, idea } from './fixtures/generation'

const call = { action: 'Book a free audit call', url: 'https://northwind.example/audit' }
const guide = { action: 'Download the freight audit checklist', url: 'https://northwind.example/checklist' }
const comment = { action: 'Comment with your worst invoice error', url: null }

const audits = goal({
  id: 'goal-audits',
  title: 'Book audit calls',
  objective: 'lead_gen',
  keyMessage: 'Most freight invoices hide errors',
  ctas: [call, guide, comment]
})

describe('a goal with several calls to action', () => {
  it('keeps them trimmed, without blank rows or repeats, and at most five', () => {
    assert.deepStrictEqual(
      cleanGoalCtas([
        { action: '  Book a call ', url: ' https://a.example ' },
        { action: '', url: '' },
        { action: 'book a call', url: 'https://a.example' },
        { action: '', url: 'https://b.example' }
      ]),
      [
        { action: 'Book a call', url: 'https://a.example' },
        { action: '', url: 'https://b.example' }
      ]
    )
    const many = Array.from({ length: 8 }, (_, i) => ({ action: `Step ${i}`, url: null }))
    assert.strictEqual(cleanGoalCtas(many).length, MAX_GOAL_CTAS)
  })

  it('refuses more than five, or a link that is not a web address, when saved', () => {
    const payload = {
      title: 'Book calls',
      objectiveType: 'lead_gen',
      keyMessage: 'Clean books help founders decide',
      linkStrategy: 'first_comment'
    }
    const six = Array.from({ length: 6 }, (_, i) => ({ action: `Step ${i}`, url: '' }))
    assert.strictEqual(GoalPayloadSchema.safeParse({ ...payload, ctas: six }).success, false)
    assert.strictEqual(
      GoalPayloadSchema.safeParse({ ...payload, ctas: [{ action: 'Read', url: 'ftp://x.example' }] }).success,
      false
    )
    assert.strictEqual(
      GoalPayloadSchema.safeParse({ ...payload, ctas: [call, guide, { action: '', url: '' }] }).success,
      true
    )
  })

  it("reads an older idea's copy, which kept one call to action", () => {
    const legacy = {
      title: 'Old',
      objective: 'lead_gen',
      keyMessage: null,
      desiredAction: 'Book a call',
      targetUrl: 'https://old.example/book',
      linkStrategy: 'first_comment' as const
    }
    assert.deepStrictEqual(goalCtasOf(legacy), [
      { action: 'Book a call', url: 'https://old.example/book' }
    ])
    const ctx = withIdeaGoal(
      context({ account: account() }),
      idea({ goalId: 'deleted-goal', goalIds: ['deleted-goal'], goalSnapshot: legacy })
    )
    assert.deepStrictEqual(goalCtasOf(ctx.primaryGoal), goalCtasOf(legacy))
    assert.match(describeCta(ctx), /Steer the reader toward: Book a call\./)
  })

  it('keeps all of them on the copy an idea keeps', () => {
    assert.deepStrictEqual(snapshotGoal(audits).ctas, [call, guide, comment])
  })

  it('shows every action in the goal blocks', () => {
    const block = renderGoalBlock(audits)
    for (const cta of [call, guide, comment]) assert.ok(block.includes(`- ${cta.action}`), cta.action)
    assert.ok(renderGoalsBlock([audits]).includes(`${call.action}; ${guide.action}; ${comment.action}`))
    assert.strictEqual(
      goalActionText(audits),
      `${call.action}; or ${guide.action}; or ${comment.action}`
    )
  })

  it('asks the post for one of them, the one its argument leads to', () => {
    const text = describeCta(context({ account: account(), goal: audits }))
    assert.match(text, /one of the goal's actions, the one this post's argument leads to/)
    for (const cta of [call, guide, comment]) assert.ok(text.includes(`"${cta.action}"`), cta.action)
    assert.match(text, /Ask for one only/)
    assert.match(text, /beyond the actions above/)
  })

  it('places the link of the action the post asks for, the first when it asks for none', () => {
    const link = describeGoalLink(audits)!
    assert.ok(link.includes(`"${call.action}": ${call.url}`))
    assert.ok(link.includes(`"${guide.action}": ${guide.url}`))
    assert.ok(link.endsWith(`when it asks for none of them, ${call.url}`))
    const ctx = withIdeaGoal(
      context({ account: account(), goal: audits }),
      idea({ goalId: audits.id, goalIds: [audits.id] })
    )
    const prompt = draftingPrompt.buildPrompt(ctx, idea({ goalId: audits.id }))
    assert.ok(prompt.includes(`place any link here (use ${link})`))
  })

  it('names a single link plainly, as before', () => {
    const one = goal({ ctas: [call, comment] })
    assert.strictEqual(describeGoalLink(one), call.url)
    assert.strictEqual(describeGoalLink(goal({ ctas: [comment] })), null)
  })

  it('lets a post carry any of their links', () => {
    const ctx = context({ account: account(), goal: audits })
    const sources = collectLinkSources(ctx, idea())
    for (const url of goalLinksOf(audits)) assert.ok(sources.includes(url), url)
  })
})
