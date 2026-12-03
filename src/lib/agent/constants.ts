/**
 * Pure agent constants shared across the database schema, server services,
 * and client UI without pulling in `server-only` or AI SDK clients.
 */

export const AGENT_WORKFLOW_SKILL_SLUGS = [
  'content-strategy',
  'post-writing',
  'platform-rules',
  'publishing'
] as const

export type AgentWorkflowSkillSlug = (typeof AGENT_WORKFLOW_SKILL_SLUGS)[number]

export const AGENT_TOOL_RISK_LEVELS = ['read', 'write', 'critical'] as const
export type AgentToolRiskLevel = (typeof AGENT_TOOL_RISK_LEVELS)[number]

export const AGENT_MESSAGE_ROLES = ['user', 'assistant', 'system'] as const
export type AgentMessageRole = (typeof AGENT_MESSAGE_ROLES)[number]

export const AGENT_APPROVAL_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'executed',
  'expired'
] as const
export type AgentApprovalStatus = (typeof AGENT_APPROVAL_STATUSES)[number]
