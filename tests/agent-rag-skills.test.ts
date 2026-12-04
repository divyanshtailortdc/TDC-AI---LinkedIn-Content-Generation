import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { UIMessage } from 'ai'
import { canonicalJson, hashToolArgs } from '../src/lib/agent/approval-hash'
import {
  AGENT_TOOL_PRUNE_AGE,
  compactConversationMessages
} from '../src/lib/agent/context-compaction'
import { AGENT_WORKFLOW_SKILL_SLUGS } from '../src/lib/agent/constants'
import { fuseHybridRankings } from '../src/lib/agent/rag-rank'
import { classifyAgentTurnModel } from '../src/lib/agent/routing'
import {
  cleanLoadedSkills,
  getAgentSkill
} from '../src/lib/agent/skills'
import {
  AGENT_TOOL_ORDER,
  AGENT_TOOL_SKILL_MAP,
  checkSkillGate,
  shouldApproveStartDrafting
} from '../src/lib/agent/tools/catalog'

function userMsg(id: string, text: string): UIMessage {
  return { id, role: 'user', parts: [{ type: 'text', text }] }
}

function assistantTextMsg(id: string, text: string): UIMessage {
  return { id, role: 'assistant', parts: [{ type: 'text', text }] }
}

describe('agent hybrid RAG ranking (RRF)', () => {
  it('boosts chunks ranked high by both vector and lexical search', () => {
    const fused = fuseHybridRankings({
      vectorHits: [
        { id: 'c1', documentId: 'd1', content: 'chunk 1', score: 0.9 },
        { id: 'c2', documentId: 'd2', content: 'chunk 2', score: 0.85 },
        { id: 'c3', documentId: 'd3', content: 'chunk 3', score: 0.7 }
      ],
      lexicalHits: [
        { id: 'c2', documentId: 'd2', content: 'chunk 2', score: 0.95 },
        { id: 'c4', documentId: 'd4', content: 'chunk 4', score: 0.8 }
      ],
      limit: 4
    })

    assert.equal(fused[0]?.id, 'c2')
    assert.ok(fused.every(h => h.rrfScore > 0))
  })

  it('caps hits per document to keep multi-document diversity', () => {
    const fused = fuseHybridRankings({
      vectorHits: [
        { id: 'd1-a', documentId: 'd1', content: 'a', score: 0.95 },
        { id: 'd1-b', documentId: 'd1', content: 'b', score: 0.92 },
        { id: 'd1-c', documentId: 'd1', content: 'c', score: 0.9 },
        { id: 'd2-a', documentId: 'd2', content: 'd2a', score: 0.6 }
      ],
      lexicalHits: [
        { id: 'd1-c', documentId: 'd1', content: 'c', score: 0.88 }
      ],
      maxPerDocument: 2,
      limit: 5
    })

    const d1Count = fused.filter(f => f.documentId === 'd1').length
    assert.equal(d1Count, 2)
    assert.ok(fused.some(f => f.documentId === 'd2'))
  })
})

describe('agent workflow skills & lazy tool gating', () => {
  it('blocks gated tools until their required skill is loaded', () => {
    const loaded = new Set<typeof AGENT_WORKFLOW_SKILL_SLUGS[number]>()

    const blocked = checkSkillGate('startIdeationRun', loaded)
    assert.ok(blocked)
    assert.equal(blocked.code, 'SKILL_NOT_LOADED')
    assert.equal(blocked.requiredSkill, 'content-strategy')

    // Read & discovery tools stay unlocked
    assert.equal(checkSkillGate('listGoals', loaded), null)
    assert.equal(checkSkillGate('searchKnowledgeBase', loaded), null)

    loaded.add('content-strategy')
    assert.equal(checkSkillGate('startIdeationRun', loaded), null)
    assert.ok(checkSkillGate('approvePost', loaded))
  })

  it('keeps skill manifests, tool order, and skill requirements consistent', () => {
    const orderedSet = new Set<string>(AGENT_TOOL_ORDER)
    assert.equal(orderedSet.size, AGENT_TOOL_ORDER.length)

    for (const slug of AGENT_WORKFLOW_SKILL_SLUGS) {
      const skill = getAgentSkill(slug)
      assert.ok(skill.instructions.length > 50)
      for (const toolName of skill.enablesTools) {
        assert.ok(orderedSet.has(toolName), `Unknown tool ${toolName} in ${slug}`)
        assert.equal(
          AGENT_TOOL_SKILL_MAP[toolName as keyof typeof AGENT_TOOL_SKILL_MAP],
          slug
        )
      }
    }

    assert.deepEqual(
      cleanLoadedSkills(['publishing', 'invalid-slug', 'publishing', 'post-writing']),
      ['publishing', 'post-writing']
    )
  })

  it('requires confirmation on startDrafting for >3 ideas or video formats', () => {
    assert.equal(
      shouldApproveStartDrafting({
        ideaIds: ['a', 'b', 'c'],
        formats: ['linkedin.post', 'x.post']
      }),
      false
    )
    assert.equal(
      shouldApproveStartDrafting({
        ideaIds: ['a', 'b', 'c', 'd'],
        formats: ['linkedin.post']
      }),
      true
    )
    assert.equal(
      shouldApproveStartDrafting({
        ideaIds: ['a'],
        formats: ['instagram.reel']
      }),
      true
    )
  })
})

describe('agent turn model routing', () => {
  it('routes simple status lookups and post-approval confirmations to agent_fast', () => {
    assert.equal(
      classifyAgentTurnModel([userMsg('u1', 'What is the status of my active run?')]),
      'agent_fast'
    )
    assert.equal(
      classifyAgentTurnModel([userMsg('u1', 'List my active goals and calendar')]),
      'agent_fast'
    )
    assert.equal(
      classifyAgentTurnModel([
        userMsg('u1', 'Publish my post'),
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            {
              type: 'tool-publishOrSchedulePost',
              toolCallId: 'tc-1',
              state: 'approval-responded',
              input: { draftId: '00000000-0000-0000-0000-000000000001', mode: 'now' },
              approval: { id: 'ap-1', approved: true }
            }
          ]
        } as UIMessage
      ]),
      'agent_fast'
    )
  })

  it('routes strategy, writing, and long prompts to agent_chat', () => {
    assert.equal(
      classifyAgentTurnModel([
        userMsg('u1', 'Rewrite the hook of my latest LinkedIn post to be punchier')
      ]),
      'agent_chat'
    )
    assert.equal(
      classifyAgentTurnModel([
        userMsg('u1', 'Create a new Q4 lead gen goal targeting CTOs')
      ]),
      'agent_chat'
    )
    assert.equal(
      classifyAgentTurnModel([userMsg('u1', 'a'.repeat(160))]),
      'agent_chat'
    )
  })
})

describe('agent context compaction & canonical args hashing', () => {
  it('preserves recent turns, open approval requests, and prunes stale large tool outputs', () => {
    const bigPayload = { data: 'x'.repeat(2000) }
    const persisted = [
      { seq: 1, message: userMsg('m1', 'old prompt') },
      { seq: 2, message: assistantTextMsg('m2', 'old reply') },
      {
        seq: 3,
        message: {
          id: 'm3',
          role: 'assistant',
          parts: [
            {
              type: 'tool-listPosts',
              toolCallId: 'tc-old',
              state: 'output-available',
              input: {},
              output: bigPayload
            }
          ]
        } as UIMessage
      },
      { seq: 4, message: userMsg('m4', 'turn 4') },
      { seq: 5, message: assistantTextMsg('m5', 'turn 5') },
      { seq: 6, message: userMsg('m6', 'turn 6') },
      { seq: 7, message: assistantTextMsg('m7', 'turn 7') },
      {
        seq: 8,
        message: {
          id: 'm8',
          role: 'assistant',
          parts: [
            {
              type: 'tool-listGoals',
              toolCallId: 'tc-recent',
              state: 'output-available',
              input: {},
              output: bigPayload
            }
          ]
        } as UIMessage
      },
      { seq: 9, message: userMsg('m9', 'latest question') }
    ]

    const compacted = compactConversationMessages(persisted, {
      summary: 'Summary up to seq 2',
      summaryUpToSeq: 2,
      recentWindow: 7,
      pruneAge: AGENT_TOOL_PRUNE_AGE
    })

    assert.equal(compacted.summary, 'Summary up to seq 2')
    assert.equal(compacted.messages[0]?.id, 'm3')

    const m3ToolPart = compacted.messages[0]?.parts[0] as {
      output?: { _compacted?: boolean }
    }
    assert.equal(m3ToolPart.output?._compacted, true)

    const m8ToolPart = compacted.messages.find(m => m.id === 'm8')?.parts[0] as {
      output?: { data?: string; _compacted?: boolean }
    }
    assert.equal(m8ToolPart.output?.data, bigPayload.data)
    assert.equal(m8ToolPart.output?._compacted, undefined)
  })

  it('produces identical SHA-256 args hashes regardless of object key order', () => {
    const a = { mode: 'schedule', at: '2026-12-05T10:00:00Z', draftId: '123', nested: { b: 2, a: 1 } }
    const b = { nested: { a: 1, b: 2 }, draftId: '123', at: '2026-12-05T10:00:00Z', mode: 'schedule' }

    assert.equal(canonicalJson(a), canonicalJson(b))
    assert.equal(hashToolArgs(a), hashToolArgs(b))
    assert.notEqual(hashToolArgs(a), hashToolArgs({ ...a, mode: 'now' }))
  })
})
