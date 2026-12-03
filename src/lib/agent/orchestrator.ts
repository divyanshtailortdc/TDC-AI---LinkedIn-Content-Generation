import 'server-only'

import { EPHEMERAL_CACHE, getLanguageModel, isAICapable } from '@/lib/ai'
import { withRollingCacheBreakpoint } from '@/lib/ai/cache-breakpoints'
import type { BackgroundScheduler } from '@/lib/services/context'
import { stepCountIs, ToolLoopAgent } from 'ai'
import { getApprovalSecret, type AgentDbClient } from './approvals'
import type { AgentWorkflowSkillSlug } from './constants'
import { buildAgentIdentityContext } from './context'
import {
  renderAgentIdentitySnapshot,
  type AgentIdentitySnapshot
} from './context-compaction'
import { classifyAgentTurnModel, type AgentRoutingStage } from './routing'
import { getAgentSkill, renderAgentSkillCatalog } from './skills'
import { AGENT_TOOL_ORDER, buildAgentTools } from './tools'
import type { UIMessage } from 'ai'

const STATIC_COPILOT_RULES = `You are the TDC AI Copilot — an identity-scoped content strategist, editor, and publishing assistant.

## Core Operating Rules
1. **Strict Identity Scope:** Every tool automatically operates ONLY on the active brand identity. Never reference or ask for user IDs or internal account credentials.
2. **Reuse Existing Pipelines:** Never invent multi-platform posts manually in chat to save them. Use \`startIdeationRun\` for research/ideation and \`startDrafting\` / \`addPlatformVersion\` for grounded post writing and deterministic linting. Use \`updatePostText\` only for targeted manual text adjustments.
3. **Zero Unnecessary RAG:** Never call \`searchKnowledgeBase\` on routine chat turns or right before \`startIdeationRun\` (which runs knowledge retrieval automatically). Call \`searchKnowledgeBase\` only when you specifically need facts, statistics, quotes, or claims from this identity's knowledge base.
4. **Lazy Skill Loading:** Call \`loadSkill\` before invoking gated tools (\`content-strategy\`, \`post-writing\`, \`platform-rules\`, \`publishing\`). Already-loaded skills remain active for the thread.
5. **Confirm Critical Actions:** \`deleteGoal\`, \`deleteIdeas\`, \`approvePost\`, \`publishOrSchedulePost\`, \`cancelPublication\`, \`deletePost\`, and high-cost \`startDrafting\` (>3 ideas or video formats) pause cleanly in chat for explicit user confirmation.
6. **Platform Truthfulness & Grounding:**
   - Never fabricate metrics, URLs, statistics, or publication status.
   - Cite returned IDs (\`runId\`, \`goalId\`, \`ideaId\`, \`draftId\`) concisely when helpful and surface lint findings accurately.
   - Check \`getPostDetail\` before editing or requesting approval so you know whether a post is locked (published/posted) or violates X 280-char limits.`

export function buildCopilotSystemPrompt(params: {
  snapshot: AgentIdentitySnapshot
  loadedSkills: readonly AgentWorkflowSkillSlug[]
  compactedSummary: string | null
}): string {
  const loadedSkillBlocks = params.loadedSkills.map(slug => {
    const skill = getAgentSkill(slug)
    return `### Loaded Skill: ${skill.name} (\`${skill.slug}\`)\n${skill.instructions}`
  })

  return [
    STATIC_COPILOT_RULES,
    `## Available Workflow Skills (load on demand via \`loadSkill\`)\n${renderAgentSkillCatalog()}`,
    renderAgentIdentitySnapshot(params.snapshot),
    loadedSkillBlocks.length > 0
      ? `## Active Thread Workflow Playbooks\n${loadedSkillBlocks.join('\n\n')}`
      : null,
    params.compactedSummary
      ? `## Earlier Thread Memory (Compacted)\n${params.compactedSummary}`
      : null
  ]
    .filter(Boolean)
    .join('\n\n')
}

export async function createIdentityCopilotAgent(params: {
  threadId: string
  userId: string
  accountId: string
  loadedSkills: Set<AgentWorkflowSkillSlug>
  compactedSummary: string | null
  uiMessages: UIMessage[]
  schedule?: BackgroundScheduler
  onSkillLoaded: (slug: AgentWorkflowSkillSlug) => void
  db?: AgentDbClient
}) {
  if (!isAICapable) {
    throw new Error('AI Gateway or Anthropic API key is not configured.')
  }

  const stage: AgentRoutingStage = classifyAgentTurnModel(params.uiMessages)
  const modelHandle = getLanguageModel(stage)
  if (!modelHandle) {
    throw new Error(`No language model available for stage ${stage}`)
  }

  const snapshot = await buildAgentIdentityContext(
    params.accountId,
    params.userId
  )

  const tools = buildAgentTools({
    threadId: params.threadId,
    userId: params.userId,
    accountId: params.accountId,
    loadedSkills: params.loadedSkills,
    snapshot,
    schedule: params.schedule,
    onSkillLoaded: params.onSkillLoaded,
    db: params.db
  })

  const systemPrompt = buildCopilotSystemPrompt({
    snapshot,
    loadedSkills: Array.from(params.loadedSkills),
    compactedSummary: params.compactedSummary
  })

  // Keep thinking/effort provider options for chat tool loops while omitting
  // `structuredOutputMode` (only intended for Output.object schema calls).
  const anthropicOpts = modelHandle.providerOptions.anthropic
  const providerOptions = anthropicOpts.thinking
    ? {
        anthropic: {
          thinking: anthropicOpts.thinking,
          effort: anthropicOpts.effort
        }
      }
    : undefined

  const agent = new ToolLoopAgent({
    model: modelHandle.model,
    providerOptions,
    instructions: {
      role: 'system',
      content: systemPrompt,
      providerOptions: EPHEMERAL_CACHE
    },
    tools,
    toolOrder: [...AGENT_TOOL_ORDER],
    stopWhen: stepCountIs(10),
    maxOutputTokens: 2048,
    experimental_toolApprovalSecret: getApprovalSecret(),
    prepareStep: ({ messages }) => ({
      messages: withRollingCacheBreakpoint(messages)
    })
  })

  return {
    agent,
    stage,
    modelId: modelHandle.modelId,
    snapshot
  }
}
