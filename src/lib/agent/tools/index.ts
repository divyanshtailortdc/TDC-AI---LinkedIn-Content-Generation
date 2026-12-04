import 'server-only'

import { buildPublishingTools } from './publishing-tools'
import { buildReadTools } from './read-tools'
import { type AgentToolRuntime } from './shared'
import { buildStrategyTools } from './strategy-tools'
import { buildWritingTools } from './writing-tools'

export {
  AGENT_TOOL_ORDER,
  AGENT_TOOL_RISK_MAP,
  AGENT_TOOL_SKILL_MAP,
  checkSkillGate,
  shouldApproveStartDrafting,
  type AgentToolName
} from './catalog'
export type { AgentToolRuntime } from './shared'

export function buildAgentTools(runtime: AgentToolRuntime) {
  return {
    ...buildReadTools(runtime),
    ...buildStrategyTools(runtime),
    ...buildWritingTools(runtime),
    ...buildPublishingTools(runtime)
  }
}

export type AgentToolSet = ReturnType<typeof buildAgentTools>
