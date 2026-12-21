import 'server-only'

import type { ToolSet } from 'ai'
import type { ActionLog } from './actions'
import {
  skillRefusal,
  toolSpec,
  type AssistantSkillId
} from './tool-registry'

/**
 * The one wrapper every tool of Robin's runs through, driven by the tool
 * registry (./tool-registry.ts):
 *
 * 1. A tool whose skill is not loaded refuses (nothing is done or logged),
 *    so Robin plans with the skill's steps in front of it. A critical tool
 *    also refuses unless the user approved this very call in this turn, on
 *    its card or on an earlier card that already said yes to it (a rewrite
 *    the user asked for with Fix these or Change it).
 * 2. A tool that changes something is recorded before it runs and its
 *    outcome after (./actions.ts); a call already recorded does not run
 *    again. A background tool's outcome is recorded by its own work.
 * 3. Reading tools run as they are.
 *
 * The tool list sent to the model never changes (it keeps the prompt cache
 * warm); the gate is here, in the tools themselves.
 */

export interface ToolGuard {
  /** Skills loaded so far: earlier in the chat, and by loadSkill in this reply. */
  loadedSkills: ReadonlySet<AssistantSkillId>
  actions: ActionLog
  /** The reason the user gave with each approval answered in this turn, by call id. */
  approvalReasons: ReadonlyMap<string, string | undefined>
  /**
   * A call the user approved on an earlier card in this turn: what they
   * approved, for the log; undefined when they did not.
   */
  approvedEarlier?: (toolCallId: string) => string | undefined
}

/** The error a tool returned to the model, if any. */
export function errorOf(output: unknown): string | undefined {
  if (!output || typeof output !== 'object') return undefined
  const error = (output as { error?: unknown }).error
  return typeof error === 'string' ? error : undefined
}

const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === 'object' && value !== null && Symbol.asyncIterator in value

export const NOT_APPROVED =
  'This runs only after the user approves it on its card, and no card was shown, so nothing was done. Call it again on its own: its skill is loaded now, so the card shows.'

export function guardTools(tools: ToolSet, guard: ToolGuard): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, t]) => {
      const spec = toolSpec(name)
      if (!spec) throw new Error(`Robin's tool ${name} is not in the registry.`)
      const execute = t.execute
      if (!execute) return [name, t]
      const risk = spec.risk
      return [
        name,
        {
          ...t,
          execute: async (
            input: unknown,
            options: Parameters<typeof execute>[1]
          ) => {
            if (spec.skill && !guard.loadedSkills.has(spec.skill))
              return skillRefusal(spec.skill)
            if (risk === 'read') return execute(input, options)

            const { toolCallId } = options
            // A critical tool runs only as the answer to its approval card.
            // Called in the same step as loadSkill, it was read before the
            // skill was loaded, so no card was asked for (approvalWhenLoaded
            // in ./agent.ts) and the SDK runs it straight after loadSkill.
            // Nothing is done or logged; the chat shows nothing for it.
            const answered = guard.approvalReasons.has(toolCallId)
            const earlier =
              risk === 'critical' && !answered
                ? guard.approvedEarlier?.(toolCallId)
                : undefined
            if (risk === 'critical' && !answered && earlier === undefined)
              return spec.skill
                ? { ...skillRefusal(spec.skill), error: NOT_APPROVED }
                : { error: NOT_APPROVED }
            const started = await guard.actions.start({
              toolName: name,
              toolCallId,
              risk,
              input,
              ...(risk === 'critical'
                ? {
                    approved: true,
                    reason: answered
                      ? guard.approvalReasons.get(toolCallId)
                      : earlier
                  }
                : {})
            })
            if (!started.ok) return { error: started.error }
            try {
              const output: unknown = await execute(input, options)
              if (isAsyncIterable(output))
                throw new Error(`Robin's tool ${name} must not stream.`)
              const error = errorOf(output)
              if (error) await guard.actions.finish(toolCallId, { error })
              else if (!spec.background)
                await guard.actions.finish(toolCallId, { result: output })
              return output
            } catch (err) {
              await guard.actions.finish(toolCallId, {
                error: err instanceof Error ? err.message : String(err)
              })
              throw err
            }
          }
        }
      ]
    })
  )
}
