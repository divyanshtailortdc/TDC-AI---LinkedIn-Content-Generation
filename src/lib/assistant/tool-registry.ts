/**
 * Robin's tools in one place: what each one risks, the skill it needs, who
 * answers it, and what the chat calls it. The server (src/lib/assistant) and
 * the chat panel (src/components/assistant) both read it; every other list
 * of tool names is derived from it. No server code here.
 *
 * - read: looks something up.
 * - write: changes something. Logged in agent_actions (./actions.ts).
 * - critical: changes something only after the user approves it on a card
 *   (signed by the server, ./agent.ts), and runs with what the user chose
 *   there (./approval-choices.ts). Logged, with the user's answer.
 *
 * Every step that decides something for the user is critical or a card the
 * user answers: starting an idea run or reading a file (goals), rewriting a
 * post, approving, publishing, and adding, changing, leaving out or removing
 * a website. Robin suggests; the user picks.
 */

/** The skills Robin loads before a task (./skills.ts). */
export const ASSISTANT_SKILL_IDS = [
  'create-posts',
  'publish-posts',
  'manage-websites'
] as const
export type AssistantSkillId = (typeof ASSISTANT_SKILL_IDS)[number]

export const isAssistantSkillId = (value: unknown): value is AssistantSkillId =>
  typeof value === 'string' &&
  (ASSISTANT_SKILL_IDS as readonly string[]).includes(value)

/** What the chat calls each skill. */
export const ASSISTANT_SKILL_TITLES: Record<AssistantSkillId, string> = {
  'create-posts': 'Create posts',
  'publish-posts': 'Publish posts',
  'manage-websites': 'Manage websites'
}

export type ToolRisk = 'read' | 'write' | 'critical'

export interface AssistantToolSpec {
  risk: ToolRisk
  /** The skill that must be loaded before it runs; until then it refuses. */
  skill?: AssistantSkillId
  /**
   * Answered by the browser: the model calls it, a card shows it, and the
   * user's choice (or the finished background work) is its result.
   */
  answeredBy?: 'browser'
  /** Its work goes on after the reply; its action stays running until then. */
  background?: true
  /** Its result means data changed, though it changes nothing itself. */
  refreshesPage?: true
  /** What the chat says while it runs and once it has. */
  label: { running: string; done: string }
}

const TOOLS = {
  searchKnowledge: {
    risk: 'read',
    label: { running: 'Searching', done: 'Searched' }
  },
  getKnowledgeDocument: {
    risk: 'read',
    label: { running: 'Reading a page', done: 'Read' }
  },
  listKnowledgeSources: {
    risk: 'read',
    label: {
      running: 'Checking your websites',
      done: 'Checked your websites'
    }
  },
  addKnowledgeSource: {
    risk: 'critical',
    skill: 'manage-websites',
    label: { running: 'Adding a website', done: 'Added' }
  },
  refreshKnowledgeSource: {
    risk: 'write',
    skill: 'manage-websites',
    label: { running: 'Asking for a new read', done: 'Queued a new read' }
  },
  updateKnowledgeSource: {
    risk: 'critical',
    skill: 'manage-websites',
    label: {
      running: 'Changing how a website is read',
      done: 'Changed how a website is read'
    }
  },
  excludeKnowledgePage: {
    risk: 'critical',
    skill: 'manage-websites',
    label: { running: 'Leaving a page out', done: 'Left a page out' }
  },
  removeKnowledgeSource: {
    risk: 'critical',
    skill: 'manage-websites',
    label: { running: 'Removing a website', done: 'Removed' }
  },
  loadSkill: {
    risk: 'read',
    label: { running: 'Planning the steps', done: 'Planned the steps' }
  },
  listGoals: {
    risk: 'read',
    label: { running: 'Checking your goals', done: 'Checked your goals' }
  },
  listSkills: {
    risk: 'read',
    label: { running: 'Checking your skills', done: 'Checked your skills' }
  },
  listIdeas: {
    risk: 'read',
    label: { running: 'Checking your ideas', done: 'Checked your ideas' }
  },
  listPosts: {
    risk: 'read',
    label: { running: 'Checking your posts', done: 'Checked your posts' }
  },
  getPost: {
    risk: 'read',
    label: { running: 'Reading the post', done: 'Read the post' }
  },
  startIdeaRun: {
    risk: 'critical',
    skill: 'create-posts',
    label: { running: 'Starting an idea run', done: 'Started an idea run' }
  },
  ideasFromFile: {
    risk: 'critical',
    skill: 'create-posts',
    label: {
      running: 'Reading the file for ideas',
      done: 'Found ideas in the file'
    }
  },
  pickIdeas: {
    risk: 'read',
    answeredBy: 'browser',
    label: { running: 'Getting ideas ready', done: 'Picked ideas' }
  },
  writePosts: {
    risk: 'write',
    skill: 'create-posts',
    label: { running: 'Starting to write the posts', done: 'Writing the posts' }
  },
  waitForPosts: {
    risk: 'read',
    answeredBy: 'browser',
    refreshesPage: true,
    label: { running: 'Following the writing', done: 'Posts written' }
  },
  revisePost: {
    risk: 'critical',
    skill: 'create-posts',
    background: true,
    label: { running: 'Starting a rewrite', done: 'Rewriting the post' }
  },
  waitForRevisions: {
    risk: 'read',
    answeredBy: 'browser',
    refreshesPage: true,
    label: { running: 'Following the rewrites', done: 'Rewrites done' }
  },
  approvePosts: {
    risk: 'critical',
    skill: 'create-posts',
    label: { running: 'Approving the posts', done: 'Approved' }
  },
  publishPosts: {
    risk: 'critical',
    skill: 'publish-posts',
    label: { running: 'Publishing the posts', done: 'Published' }
  }
} satisfies Record<string, AssistantToolSpec>

export type AssistantToolName = keyof typeof TOOLS

export const ASSISTANT_TOOLS: Readonly<
  Record<AssistantToolName, AssistantToolSpec>
> = TOOLS

/** Every tool Robin has; a saved chat keeps only calls to these. */
export const ASSISTANT_TOOL_NAMES = Object.keys(TOOLS) as AssistantToolName[]

export const isAssistantToolName = (name: string): name is AssistantToolName =>
  Object.hasOwn(TOOLS, name)

export const toolSpec = (name: string): AssistantToolSpec | undefined =>
  isAssistantToolName(name) ? ASSISTANT_TOOLS[name] : undefined

/** Answered by a card in the browser, not run on the server. */
export const isClientTool = (name: string): boolean =>
  toolSpec(name)?.answeredBy === 'browser'

/** Runs only after the user approves it on a card. */
export const needsApproval = (name: string): boolean =>
  toolSpec(name)?.risk === 'critical'

/** Changes something: logged as an action. */
export const isChangingTool = (name: string): boolean => {
  const risk = toolSpec(name)?.risk
  return risk === 'write' || risk === 'critical'
}

/** Its finished result may change what the page behind the chat shows. */
export const changesPageData = (name: string): boolean =>
  isChangingTool(name) || toolSpec(name)?.refreshesPage === true

/** The skill a tool needs, if any. */
export const skillOfTool = (name: string): AssistantSkillId | undefined =>
  toolSpec(name)?.skill

/** The tools a skill unlocks. */
export const toolsOfSkill = (skill: AssistantSkillId): AssistantToolName[] =>
  ASSISTANT_TOOL_NAMES.filter(name => ASSISTANT_TOOLS[name].skill === skill)

/**
 * What a tool returns when Robin calls it before loading its skill: a note
 * for the model, which loads the skill and calls the tool again. Nothing was
 * done, so the chat shows nothing for it and nothing is logged.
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

/** Most ideas one pick card offers, and most posts one writePosts call writes. */
export const MAX_PICKED_IDEAS = 6
/** Most posts one approval or publishing card holds, and one waitForRevisions follows. */
export const MAX_BATCH_POSTS = 10
/** The longest change a user can ask for on an approval card. */
export const MAX_CHANGE_CHARS = 900
