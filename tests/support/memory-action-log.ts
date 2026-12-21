import {
  ALREADY_RAN,
  type ActionCall,
  type ActionLog,
  type ActionOutcome
} from '../../src/lib/assistant/actions'

export interface MemoryAction {
  call: ActionCall
  status: 'running' | 'done' | 'failed' | 'declined'
  outcome?: ActionOutcome
}

/**
 * Robin's action log kept in memory, as databaseActionLog keeps it in
 * agent_actions: one row per call id, so a call recorded once is refused.
 */
export function memoryActionLog(): ActionLog & {
  rows: Map<string, MemoryAction>
} {
  const rows = new Map<string, MemoryAction>()
  return {
    rows,
    async start(call) {
      if (rows.has(call.toolCallId)) return { ok: false, error: ALREADY_RAN }
      rows.set(call.toolCallId, { call, status: 'running' })
      return { ok: true }
    },
    async finish(toolCallId, outcome) {
      const row = rows.get(toolCallId)
      if (row?.status !== 'running') return
      row.status = outcome.error ? 'failed' : 'done'
      row.outcome = outcome
    },
    async declined(call) {
      if (!rows.has(call.toolCallId))
        rows.set(call.toolCallId, { call, status: 'declined' })
    }
  }
}
