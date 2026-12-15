/**
 * Robin's tool names, shared by the server (src/lib/assistant) and the chat
 * panel (src/components/assistant). No server code here.
 */

/** The skills Robin loads before a task (src/lib/assistant/skills.ts). */
export const ASSISTANT_SKILL_IDS = [
  'create-posts',
  'publish-posts',
  'manage-websites'
] as const
export type AssistantSkillId = (typeof ASSISTANT_SKILL_IDS)[number]

export const isAssistantSkillId = (value: unknown): value is AssistantSkillId =>
  typeof value === 'string' &&
  (ASSISTANT_SKILL_IDS as readonly string[]).includes(value)

/**
 * What a tool returns when Robin calls it before loading its skill: a note
 * for the model, which loads the skill and calls the tool again. Nothing was
 * done, so the chat shows nothing for it.
 */
export function skillRefusal(skill: AssistantSkillId) {
  return {
    error: `Call loadSkill with "${skill}" first, then follow its steps.`,
    skillNeeded: skill
  }
}

export const isSkillRefusal = (output: unknown): boolean =>
  typeof output === 'object' &&
  output !== null &&
  isAssistantSkillId((output as { skillNeeded?: unknown }).skillNeeded)

/**
 * Tools the browser answers: the model calls them, the chat shows a card,
 * and the user's choice (or the finished background work) is the result.
 */
export const CLIENT_TOOLS = ['pickIdeas', 'waitForPosts'] as const
export type ClientToolName = (typeof CLIENT_TOOLS)[number]

export const isClientTool = (name: string): name is ClientToolName =>
  (CLIENT_TOOLS as readonly string[]).includes(name)

/** Tools that change something the page behind the chat may show. */
export const CHANGING_TOOLS = new Set([
  'addKnowledgeSource',
  'refreshKnowledgeSource',
  'updateKnowledgeSource',
  'excludeKnowledgePage',
  'removeKnowledgeSource',
  'startIdeaRun',
  'writePosts',
  'revisePost',
  'approvePost',
  'publishPost'
])

/** Every tool Robin has (src/lib/assistant/agent.ts); a saved chat keeps only calls to these. */
export const ASSISTANT_TOOL_NAMES = [
  'searchKnowledge',
  'getKnowledgeDocument',
  'listKnowledgeSources',
  'addKnowledgeSource',
  'refreshKnowledgeSource',
  'updateKnowledgeSource',
  'excludeKnowledgePage',
  'removeKnowledgeSource',
  'loadSkill',
  'listGoals',
  'listSkills',
  'listIdeas',
  'listPosts',
  'getPost',
  'startIdeaRun',
  'pickIdeas',
  'writePosts',
  'waitForPosts',
  'revisePost',
  'approvePost',
  'publishPost'
] as const

/** Most ideas one pick card offers, and most posts one writePosts call writes. */
export const MAX_PICKED_IDEAS = 6
