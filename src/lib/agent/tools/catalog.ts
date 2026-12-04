import type { AgentToolRiskLevel, AgentWorkflowSkillSlug } from '../constants'
import { isVideoFormat } from '@/lib/video/formats'

/**
 * Deterministic ordering of all 27 copilot tools so `ToolLoopAgent({ toolOrder })`
 * guarantees an identical tool-definition prefix across turns for Anthropic caching.
 */
export const AGENT_TOOL_ORDER = [
  'loadSkill',
  'getIdentityOverview',
  'searchKnowledgeBase',
  'listKnowledgeDocuments',
  'listGoals',
  'listIdeas',
  'listPosts',
  'getPostDetail',
  'getRunStatus',
  'getCalendarOverview',
  'suggestGoals',
  'saveGoal',
  'deleteGoal',
  'startIdeationRun',
  'stopIdeationRun',
  'decideIdeas',
  'deleteIdeas',
  'startDrafting',
  'updatePostText',
  'regeneratePost',
  'regeneratePostMedia',
  'addPlatformVersion',
  'approvePost',
  'planPostSchedule',
  'publishOrSchedulePost',
  'cancelPublication',
  'deletePost'
] as const

export type AgentToolName = (typeof AGENT_TOOL_ORDER)[number]

/**
 * Workflow skill required before a tool may execute. Always-available read and
 * discovery tools omit an entry so normal conversation requires zero skill calls.
 */
export const AGENT_TOOL_SKILL_MAP: Partial<
  Record<AgentToolName, AgentWorkflowSkillSlug>
> = {
  suggestGoals: 'content-strategy',
  saveGoal: 'content-strategy',
  deleteGoal: 'content-strategy',
  startIdeationRun: 'content-strategy',
  stopIdeationRun: 'content-strategy',
  decideIdeas: 'content-strategy',
  deleteIdeas: 'content-strategy',
  startDrafting: 'post-writing',
  updatePostText: 'post-writing',
  regeneratePost: 'post-writing',
  regeneratePostMedia: 'post-writing',
  addPlatformVersion: 'platform-rules',
  approvePost: 'platform-rules',
  planPostSchedule: 'publishing',
  publishOrSchedulePost: 'publishing',
  cancelPublication: 'publishing',
  deletePost: 'publishing'
}

export const AGENT_TOOL_RISK_MAP: Record<AgentToolName, AgentToolRiskLevel> = {
  loadSkill: 'read',
  getIdentityOverview: 'read',
  searchKnowledgeBase: 'read',
  listKnowledgeDocuments: 'read',
  listGoals: 'read',
  listIdeas: 'read',
  listPosts: 'read',
  getPostDetail: 'read',
  getRunStatus: 'read',
  getCalendarOverview: 'read',
  suggestGoals: 'write',
  saveGoal: 'write',
  deleteGoal: 'critical',
  startIdeationRun: 'write',
  stopIdeationRun: 'write',
  decideIdeas: 'write',
  deleteIdeas: 'critical',
  startDrafting: 'write',
  updatePostText: 'write',
  regeneratePost: 'write',
  regeneratePostMedia: 'write',
  addPlatformVersion: 'write',
  approvePost: 'critical',
  planPostSchedule: 'write',
  publishOrSchedulePost: 'critical',
  cancelPublication: 'critical',
  deletePost: 'critical'
}

export interface SkillGateError {
  ok: false
  code: 'SKILL_NOT_LOADED'
  requiredSkill: AgentWorkflowSkillSlug
  error: string
}

/**
 * Enforces lazy workflow-skill gating inside tool execution instead of mutating
 * the static tool array (which would invalidate Anthropic's prompt prefix cache).
 */
export function checkSkillGate(
  toolName: AgentToolName,
  loadedSkills: ReadonlySet<AgentWorkflowSkillSlug>
): SkillGateError | null {
  const required = AGENT_TOOL_SKILL_MAP[toolName]
  if (!required || loadedSkills.has(required)) return null
  return {
    ok: false,
    code: 'SKILL_NOT_LOADED',
    requiredSkill: required,
    error: `Call loadSkill({ slug: "${required}" }) first before executing ${toolName}.`
  }
}

/**
 * Large drafting batches (>3 ideas) or video formats incur higher AI spend and
 * longer worker queue time, so they require explicit chat confirmation.
 */
export function shouldApproveStartDrafting(input: {
  ideaIds: readonly string[]
  formats?: readonly string[]
}): boolean {
  if (input.ideaIds.length > 3) return true
  if (input.formats?.some(format => isVideoFormat(format))) return true
  return false
}
