import { isToolUIPart, type UIMessage } from 'ai'

export const AGENT_RECENT_WINDOW = 12
export const AGENT_HARD_FALLBACK_WINDOW = 16
export const AGENT_TOOL_PRUNE_AGE = 4
export const AGENT_MAX_TOOL_OUTPUT_CHARS = 1200

export interface PersistedTurnMessage {
  seq: number
  message: UIMessage
}

export interface AgentGoalSummary {
  id: string
  title: string
  objective: string
  keyMessage: string | null
  targetUrl: string | null
  linkStrategy: 'body' | 'first_comment'
  platforms: string[]
  isActive: boolean
}

export interface AgentIdentitySnapshot {
  accountId: string
  name: string
  handle: string
  accountType: string
  company: string | null
  headline: string
  industry: string | null
  websiteUrl: string | null
  voice: {
    tone: string
    perspective: string
    formality: number
    directness: number
    emojiPolicy: string
    hashtagPolicy: string
    bannedWords: string[]
  }
  offerings: Array<{ name: string; type: string; url: string | null }>
  audiences: string[]
  goals: AgentGoalSummary[]
  enabledFormats: string[]
  activeSkills: Array<{
    name: string
    source: 'identity' | 'shared'
    platforms: string[]
  }>
  knowledgeDocCount: number
  connections: Array<{
    platform: string
    status: string
    name: string | null
    autoPublish: boolean
  }>
  latestRun: {
    id: string
    status: string
    channel: string | null
    currentStep: number
    totalSteps: number
  } | null
  spend: {
    dayUsd: number
    dayLimitUsd: number
    windowUsd: number
    windowLimitUsd: number
  }
}

function hasPendingApprovalPart(message: UIMessage): boolean {
  return message.parts.some(
    part =>
      isToolUIPart(part) &&
      (part.state === 'approval-requested' || part.state === 'approval-responded')
  )
}

function pruneToolOutputPart(part: UIMessage['parts'][number]): UIMessage['parts'][number] {
  if (!isToolUIPart(part) || part.state !== 'output-available') return part
  let serialized = ''
  try {
    serialized = JSON.stringify(part.output)
  } catch {
    return part
  }
  if (!serialized || serialized.length <= AGENT_MAX_TOOL_OUTPUT_CHARS) {
    return part
  }
  return {
    ...part,
    output: {
      _compacted: true,
      originalChars: serialized.length,
      preview: serialized.slice(0, 320),
      note: 'Older tool output compacted to save context. Re-run the read tool if exact fields are needed.'
    }
  }
}

/**
 * Keeps the sliding window of recent messages (respecting any already-summarized
 * prefix when `summary` is present) and compacts bulky tool outputs that are
 * older than `AGENT_TOOL_PRUNE_AGE` turns from the end.
 */
export function compactConversationMessages(
  persisted: PersistedTurnMessage[],
  options: {
    summary: string | null
    summaryUpToSeq: number
    recentWindow?: number
    hardWindow?: number
    pruneAge?: number
  }
): {
  summary: string | null
  messages: UIMessage[]
} {
  const recentWindow = options.recentWindow ?? AGENT_RECENT_WINDOW
  const hardWindow = options.hardWindow ?? AGENT_HARD_FALLBACK_WINDOW
  const pruneAge = options.pruneAge ?? AGENT_TOOL_PRUNE_AGE

  const sorted = [...persisted].sort((a, b) => a.seq - b.seq)
  let sliceStart = 0

  if (options.summary && options.summaryUpToSeq > 0) {
    const firstAfterSummary = sorted.findIndex(
      entry => entry.seq > options.summaryUpToSeq
    )
    sliceStart = firstAfterSummary === -1 ? sorted.length : firstAfterSummary
    // Guarantee at least recentWindow entries when available, never dropping
    // pending approval interactions.
    const minWindowStart = Math.max(0, sorted.length - recentWindow)
    if (sliceStart > minWindowStart) {
      sliceStart = minWindowStart
    }
  } else if (sorted.length > hardWindow) {
    sliceStart = sorted.length - hardWindow
  }

  // Pull sliceStart back if any earlier entry holds an open approval request
  while (sliceStart > 0 && hasPendingApprovalPart(sorted[sliceStart - 1]!.message)) {
    sliceStart -= 1
  }

  const kept = sorted.slice(sliceStart).map(entry => entry.message)
  const pruneBeforeIndex = Math.max(0, kept.length - pruneAge)

  const messages = kept.map((msg, index) => {
    if (index >= pruneBeforeIndex || msg.role !== 'assistant') {
      return msg
    }
    return {
      ...msg,
      parts: msg.parts.map(pruneToolOutputPart)
    }
  })

  return {
    summary: sliceStart > 0 ? options.summary : null,
    messages
  }
}

/**
 * Formats the identity snapshot into a concise ~400-token system prompt block.
 * Contains zero OAuth tokens, emails, or full document bodies.
 */
export function renderAgentIdentitySnapshot(
  snapshot: AgentIdentitySnapshot
): string {
  const activeGoals = snapshot.goals.filter(g => g.isActive)
  const goalsText =
    activeGoals.length === 0
      ? 'None configured yet.'
      : activeGoals
          .map(
            g =>
              `- [${g.id}] ${g.title} (${g.objective}; links: ${g.linkStrategy}${
                g.platforms.length ? `; platforms: ${g.platforms.join(',')}` : ''
              })`
          )
          .join('\n')

  const offeringsText = snapshot.offerings.length
    ? snapshot.offerings
        .map(o => `${o.name} (${o.type}${o.url ? `: ${o.url}` : ''})`)
        .join('; ')
    : 'None listed'

  const skillsText = snapshot.activeSkills.length
    ? snapshot.activeSkills
        .map(
          s =>
            `${s.name} [${s.source}${s.platforms.length ? `: ${s.platforms.join(',')}` : ''}]`
        )
        .join('; ')
    : 'None'

  const connectionsText = snapshot.connections.length
    ? snapshot.connections
        .map(
          c =>
            `${c.platform}: ${c.status}${c.autoPublish ? ' (auto-publish on)' : ''}`
        )
        .join('; ')
    : 'No social channels connected'

  const runText = snapshot.latestRun
    ? `${snapshot.latestRun.id} (${snapshot.latestRun.status}${
        snapshot.latestRun.channel ? `, channel: ${snapshot.latestRun.channel}` : ''
      })`
    : 'None'

  return [
    `## Active Brand Identity`,
    `- Name: ${snapshot.name} (${snapshot.handle}) | Type: ${snapshot.accountType}${
      snapshot.company ? ` | Company: ${snapshot.company}` : ''
    }${snapshot.industry ? ` | Industry: ${snapshot.industry}` : ''}`,
    `- Headline: ${snapshot.headline}`,
    snapshot.websiteUrl ? `- Website: ${snapshot.websiteUrl}` : null,
    `- Voice: tone=${snapshot.voice.tone}, perspective=${snapshot.voice.perspective}, formality=${snapshot.voice.formality}/5, directness=${snapshot.voice.directness}/5, emojis=${snapshot.voice.emojiPolicy}, hashtags="${snapshot.voice.hashtagPolicy}"${
      snapshot.voice.bannedWords.length
        ? `, banned=[${snapshot.voice.bannedWords.slice(0, 12).join(', ')}]`
        : ''
    }`,
    `- Offerings: ${offeringsText}`,
    `- Audiences: ${snapshot.audiences.length ? snapshot.audiences.join('; ') : 'Not specified'}`,
    `- Enabled Formats: ${snapshot.enabledFormats.join(', ') || 'None'}`,
    `- Knowledge Base Docs (active): ${snapshot.knowledgeDocCount} (use searchKnowledgeBase only when specific grounded proof/stats/quotes are needed)`,
    `- Active Writing Skills for this Identity: ${skillsText}`,
    `- Publishing Connections: ${connectionsText}`,
    `- Latest Ideation Run: ${runText}`,
    `- AI Budget Usage: $${snapshot.spend.dayUsd.toFixed(2)}/$${snapshot.spend.dayLimitUsd.toFixed(2)} (24h), $${snapshot.spend.windowUsd.toFixed(2)}/$${snapshot.spend.windowLimitUsd.toFixed(2)} (30d)`,
    `### Active Goals`,
    goalsText
  ]
    .filter(Boolean)
    .join('\n')
}
