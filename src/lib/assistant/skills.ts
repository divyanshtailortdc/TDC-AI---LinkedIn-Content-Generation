import type { UIMessage } from 'ai'
import { KNOWLEDGE_WRITE_TOOLS } from '../knowledge/agent-tools'
import {
  ASSISTANT_SKILL_IDS,
  isAssistantSkillId,
  type AssistantSkillId
} from './tool-names'

/**
 * Robin's skills: the steps for one kind of task, loaded with loadSkill
 * before the task starts. The tools that change something (run, write,
 * approve, publish, change websites) refuse to run until their skill is
 * loaded, so Robin plans with the steps in front of it instead of improvising.
 * Asking questions needs no skill.
 *
 * The tool list sent to the model never changes (it keeps the prompt cache
 * warm); the gate is in the tools themselves (gatedBy in ./content-tools.ts).
 */

export interface AssistantSkill {
  title: string
  /** One line for the catalog in the instructions. */
  description: string
  /** The tools that need this skill. */
  tools: readonly string[]
  instructions: string
}

const CREATE_POSTS = `# Create posts

Follow these steps in order. Every step uses the app's own pipeline: never write a post yourself in the chat.

1. **Goals.** Call listGoals and choose the active goals that fit the request. If none fit, or there are none, say a goal is needed first, link [Goals](/goals), and stop.
2. **Find ideas.** Call startIdeaRun with those goals; pass platform only when the user names one platform. The run researches and writes ideas in the background for a few minutes. Then call pickIdeas with its runId straight away, with count (the number of posts asked for; 3 if they did not say) and formats (the post formats asked for; leave out if they did not say). Do not wait or check on the run yourself: the card shows its progress and then the ideas.
   - Posts from ideas that already exist (the user names them, or asks for their approved ideas): skip the run. Find them with listIdeas and call pickIdeas with their ideaIds.
3. **The user picks.** pickIdeas returns the ideas and formats the user picked, or that they picked none (then ask what to change, and stop). Never pick for them.
4. **Write posts.** Call writePosts with exactly the picked ideaIds and formats, then waitForPosts with the same ideaIds. Writing takes a minute or two per idea; the card shows it.
5. **Checks.** waitForPosts returns each post with the problems the app's checks found. The checks decide, not you: do not judge a post yourself, and do not call a post ready while it has problems.
   - A post with problems: call revisePost with the instruction "Fix these problems: " and the problems, quoted. At most twice per post; if problems remain, say which, and go on to its approval.
6. **Approval.** For each post, one at a time, call approvePost. The app shows the user the post with Approve and Change it; do not ask for a typed confirmation first.
   - Approved: go on to the next post.
   - Declined with a reason (Change it): call revisePost with the reason as the instruction, then approvePost again.
   - Declined without a reason: leave the post as it is and go on.
7. **Next.** When every post is decided, ask whether to publish or schedule the approved ones (the publish-posts skill), unless the user already said; then load that skill.

**Skills.** The identity's skills are its own rules for the AI (how carousels end, a sign-off, what a blog links to). Its "always on" skills apply by themselves: leave skillIds out. Only when the user asks for particular skills ("use my carousel ending skill", "with the Hinglish rules") call listSkills, find the ones they mean, and pass their skillIds to startIdeaRun, writePosts and revisePost; they are used with the always-on ones. If none matches, say so and link [Skills](/identity/skills).`

const PUBLISH_POSTS = `# Publish posts

1. Only approved posts can be published. Use the posts approved in this chat, or find them with listPosts (status "approved").
2. When: "now", or a date and time in the user's time zone as YYYY-MM-DDTHH:mm. If the user did not say when, ask, and suggest a time.
3. Call publishPost once per post. The app shows the user the post, the account it goes out on and the time, with Approve; nothing is published or scheduled until they click it. Do not ask for a typed confirmation first.
   - A post on a platform that is not connected cannot be published: say so, and link [Settings](/settings).
4. After the last post, end with a short summary: for each post, its platform and either "published" with its link or "scheduled" with its time, and anything that failed with the reason.`

const MANAGE_WEBSITES = `# Manage websites

- Add, read again, change or leave out only what the user asks for in this conversation. Use listKnowledgeSources to find a website's sourceId.
- After adding or re-reading, say that the pages appear over the next few minutes. Re-reading has a cooldown of a few minutes.
- To remove a website, call removeKnowledgeSource when the user asks: the app shows them the website and asks them to approve, so do not ask for a typed confirmation first. If they decline, leave it.`

export const ASSISTANT_SKILLS: Record<AssistantSkillId, AssistantSkill> = {
  'create-posts': {
    title: 'Create posts',
    description:
      'turn a request into posts: an idea run, the user picks ideas, the posts are written and checked, and the user approves each one',
    tools: ['startIdeaRun', 'writePosts', 'revisePost', 'approvePost'],
    instructions: CREATE_POSTS
  },
  'publish-posts': {
    title: 'Publish posts',
    description:
      'publish approved posts now or schedule them through Buffer, each after the user approves it',
    tools: ['publishPost'],
    instructions: PUBLISH_POSTS
  },
  'manage-websites': {
    title: 'Manage websites',
    description:
      'add, read again, change, leave out or remove the websites in the knowledge base',
    tools: KNOWLEDGE_WRITE_TOOLS,
    instructions: MANAGE_WEBSITES
  }
}

/** The skill a tool needs, if any. */
export function skillOfTool(toolName: string): AssistantSkillId | undefined {
  return ASSISTANT_SKILL_IDS.find(id =>
    ASSISTANT_SKILLS[id].tools.includes(toolName)
  )
}

/** The catalog for the instructions: one line per skill. */
export function skillCatalog(): string {
  return ASSISTANT_SKILL_IDS.map(
    id => `- ${id}: ${ASSISTANT_SKILLS[id].description}.`
  ).join('\n')
}

type Part = UIMessage['parts'][number]
const toolPart = (part: Part, name: string) =>
  part.type === `tool-${name}` && 'state' in part
    ? (part as Part & { state: string; input?: unknown; output?: unknown })
    : null

/** The skills loaded earlier in the conversation (a loadSkill call that ran). */
export function loadedSkillsFrom(messages: UIMessage[]): Set<AssistantSkillId> {
  const loaded = new Set<AssistantSkillId>()
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const part of message.parts) {
      const call = toolPart(part, 'loadSkill')
      if (call?.state !== 'output-available') continue
      const skill = (call.input as { skill?: unknown } | undefined)?.skill
      if (isAssistantSkillId(skill)) loaded.add(skill)
    }
  }
  return loaded
}

/**
 * The ideas the user picked on a pick card in this conversation. Posts are
 * written only for these: the model never decides on its own what to spend
 * a drafting run on.
 */
export function pickedIdeaIdsFrom(messages: UIMessage[]): Set<string> {
  const picked = new Set<string>()
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const part of message.parts) {
      const call = toolPart(part, 'pickIdeas')
      if (call?.state !== 'output-available') continue
      const ids = (call.output as { ideaIds?: unknown } | undefined)?.ideaIds
      if (!Array.isArray(ids)) continue
      for (const id of ids) if (typeof id === 'string') picked.add(id)
    }
  }
  return picked
}
