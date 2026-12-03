import 'server-only'

import { db } from '@/db'
import {
  accountsTable,
  agentMessagesTable,
  agentThreadsTable,
  audiencesTable,
  goalsTable,
  knowledgeDocumentsTable,
  offeringsTable,
  preferencesTable,
  runsTable,
  voiceConfigsTable
} from '@/db/schema'
import { env } from '@/env'
import { getLanguageModel } from '@/lib/ai'
import { resolvePreferences } from '@/lib/ai/context-blocks'
import { recordAiSpend, withAiSpend } from '@/lib/ai/spend'
import { spendCountersIn } from '@/lib/ai/spend-ledger'
import { readCallUsage } from '@/lib/ai/usage'
import { getCurrentConnections } from '@/lib/publishing/current-connection'
import {
  cleanDisabledSkills,
  cleanIdentitySkills,
  resolveSkills,
  skillProfileOf
} from '@/lib/skill-library'
import { isOldNews } from '~/lib/intel/settings'
import { generateText, isTextUIPart, isToolUIPart, getToolName, type UIMessage } from 'ai'
import { and, asc, desc, eq, gt } from 'drizzle-orm'
import {
  AGENT_RECENT_WINDOW,
  type AgentIdentitySnapshot
} from './context-compaction'

export async function buildAgentIdentityContext(
  accountId: string,
  userId: string
): Promise<AgentIdentitySnapshot> {
  const [
    account,
    voice,
    offerings,
    audiences,
    allGoals,
    preferences,
    knowledgeDocs,
    latestRun,
    connections,
    spendCounters
  ] = await Promise.all([
    db.query.accountsTable.findFirst({ where: eq(accountsTable.id, accountId) }),
    db.query.voiceConfigsTable.findFirst({
      where: eq(voiceConfigsTable.accountId, accountId)
    }),
    db
      .select({
        name: offeringsTable.name,
        type: offeringsTable.type,
        url: offeringsTable.url
      })
      .from(offeringsTable)
      .where(
        and(
          eq(offeringsTable.accountId, accountId),
          eq(offeringsTable.isActive, true)
        )
      )
      .limit(10),
    db
      .select({
        name: audiencesTable.name,
        jobTitles: audiencesTable.jobTitles,
        seniority: audiencesTable.seniority,
        industries: audiencesTable.industries
      })
      .from(audiencesTable)
      .where(eq(audiencesTable.accountId, accountId))
      .limit(5),
    db
      .select()
      .from(goalsTable)
      .where(eq(goalsTable.accountId, accountId))
      .orderBy(desc(goalsTable.createdAt)),
    db.query.preferencesTable.findFirst({
      where: eq(preferencesTable.accountId, accountId)
    }),
    db
      .select({
        id: knowledgeDocumentsTable.id,
        sourceType: knowledgeDocumentsTable.sourceType,
        publishedAt: knowledgeDocumentsTable.publishedAt,
        createdAt: knowledgeDocumentsTable.createdAt
      })
      .from(knowledgeDocumentsTable)
      .where(eq(knowledgeDocumentsTable.accountId, accountId)),
    db
      .select({
        id: runsTable.id,
        status: runsTable.status,
        channel: runsTable.channel,
        currentStep: runsTable.currentStep,
        totalSteps: runsTable.totalSteps
      })
      .from(runsTable)
      .where(eq(runsTable.accountId, accountId))
      .orderBy(desc(runsTable.createdAt))
      .limit(1),
    getCurrentConnections(accountId),
    spendCountersIn(db, { userId, accountId })
  ])

  if (!account) {
    throw new Error(`Account ${accountId} not found`)
  }

  const since = account.contextSince
  const scopedGoals = since
    ? allGoals.filter(g => g.isActive || g.createdAt >= since)
    : allGoals

  const prefs = resolvePreferences(preferences, voice ?? null)
  const resolvedSkills = resolveSkills({
    profile: skillProfileOf({
      account,
      audiences,
      channelAudiences: Object.values(prefs.channels.settings).map(
        note => note?.audience
      )
    }),
    identitySkills: cleanIdentitySkills(preferences?.identitySkills),
    disabledShared: cleanDisabledSkills(preferences?.disabledSkills)
  })

  const activeKnowledgeDocs = knowledgeDocs.filter(doc => !isOldNews(doc))

  return {
    accountId: account.id,
    name: account.name,
    handle: account.handle,
    accountType: account.accountType,
    company: account.company,
    headline: account.headline,
    industry: account.industry,
    websiteUrl: account.websiteUrl,
    voice: {
      tone: voice?.tone ?? 'candid',
      perspective: voice?.perspective ?? 'I',
      formality: voice?.formality ?? 3,
      directness: voice?.directness ?? 4,
      emojiPolicy: voice?.emojiPolicy ?? 'none',
      hashtagPolicy: voice?.hashtagPolicy ?? '0-3, end of post',
      bannedWords: Array.isArray(voice?.bannedWords) ? voice.bannedWords : []
    },
    offerings,
    audiences: audiences
      .map(a => a.name || a.jobTitles?.[0])
      .filter((label): label is string => Boolean(label)),
    goals: scopedGoals.map(g => ({
      id: g.id,
      title: g.title,
      objective: g.objective,
      keyMessage: g.keyMessage,
      targetUrl: g.targetUrl,
      linkStrategy: g.linkStrategy,
      platforms: g.platforms,
      isActive: g.isActive
    })),
    enabledFormats: prefs.channels.enabledFormats,
    activeSkills: resolvedSkills.map(s => ({
      name: s.name,
      source: s.source,
      platforms: s.platforms
    })),
    knowledgeDocCount: activeKnowledgeDocs.length,
    connections: connections.map(c => ({
      platform: c.platform,
      status: c.status,
      name: c.name,
      autoPublish: c.autoPublish
    })),
    latestRun: latestRun[0] ?? null,
    spend: {
      dayUsd: spendCounters?.dayUsd ?? 0,
      dayLimitUsd: env.AI_DAILY_SPEND_LIMIT_USD,
      windowUsd: spendCounters?.windowUsd ?? 0,
      windowLimitUsd: env.AI_SPEND_LIMIT_USD
    }
  }
}

function summarizeMessageForCompaction(
  role: string,
  parts: unknown[]
): string {
  const chunks: string[] = []
  for (const raw of parts) {
    const part = raw as UIMessage['parts'][number]
    if (isTextUIPart(part) && part.text.trim()) {
      chunks.push(part.text.trim())
    } else if (isToolUIPart(part)) {
      const name = getToolName(part)
      chunks.push(`[tool:${name} state=${part.state}]`)
    }
  }
  return `${role.toUpperCase()}: ${chunks.join(' ').slice(0, 800)}`
}

/**
 * Summarizes messages older than the most recent `AGENT_RECENT_WINDOW` turns
 * using `agent_compaction` (`haiku-4-5`) so active chat context stays compact.
 * Runs asynchronously via Next.js `after()` without blocking streaming.
 */
export async function maybeCompactThreadAsync(
  threadId: string,
  actor: { userId: string; accountId: string }
): Promise<void> {
  try {
    const [thread] = await db
      .select({
        id: agentThreadsTable.id,
        summary: agentThreadsTable.summary,
        summaryUpToSeq: agentThreadsTable.summaryUpToSeq
      })
      .from(agentThreadsTable)
      .where(
        and(
          eq(agentThreadsTable.id, threadId),
          eq(agentThreadsTable.userId, actor.userId),
          eq(agentThreadsTable.accountId, actor.accountId)
        )
      )
      .limit(1)

    if (!thread) return

    const unsummarized = await db
      .select({
        seq: agentMessagesTable.seq,
        role: agentMessagesTable.role,
        parts: agentMessagesTable.parts
      })
      .from(agentMessagesTable)
      .where(
        and(
          eq(agentMessagesTable.threadId, threadId),
          eq(agentMessagesTable.accountId, actor.accountId),
          gt(agentMessagesTable.seq, thread.summaryUpToSeq)
        )
      )
      .orderBy(asc(agentMessagesTable.seq))

    // Wait until there are at least 6 messages beyond the 12-message window
    if (unsummarized.length <= AGENT_RECENT_WINDOW + 4) return

    const cutoffIndex = unsummarized.length - AGENT_RECENT_WINDOW
    const toFold = unsummarized.slice(0, cutoffIndex)
    const newUpToSeq = toFold[toFold.length - 1]?.seq
    if (!newUpToSeq) return

    const modelHandle = getLanguageModel('agent_compaction')
    if (!modelHandle) return

    const transcript = toFold
      .map(row => summarizeMessageForCompaction(row.role, row.parts))
      .join('\n')

    const result = await withAiSpend(
      {
        source: 'agent',
        userId: actor.userId,
        accountId: actor.accountId
      },
      async () => {
        const res = await generateText({
          model: modelHandle.model,
          providerOptions: modelHandle.providerOptions,
          maxOutputTokens: 450,
          system:
            'Summarize earlier copilot conversation turns into a crisp, factual bulleted memory (<250 words). Preserve all entity IDs (runId, goalId, ideaId, draftId, publicationId), decisions made (approved/rejected/published/scheduled), and user preferences.',
          prompt: [
            thread.summary
              ? `Existing summary:\n${thread.summary}\n`
              : null,
            `New turns to merge:\n${transcript}`
          ]
            .filter(Boolean)
            .join('\n')
        })
        await recordAiSpend({
          stage: 'agent_compaction',
          modelId: modelHandle.modelId,
          usage: readCallUsage(res, modelHandle.modelId)
        })
        return res.text.trim()
      }
    )

    if (!result) return

    await db
      .update(agentThreadsTable)
      .set({
        summary: result,
        summaryUpToSeq: newUpToSeq
      })
      .where(
        and(
          eq(agentThreadsTable.id, threadId),
          eq(agentThreadsTable.userId, actor.userId),
          eq(agentThreadsTable.accountId, actor.accountId)
        )
      )
  } catch (err) {
    console.error(`Agent compaction failed for thread ${threadId}:`, err)
  }
}
