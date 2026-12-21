import type { UIMessage } from 'ai'
import {
  ASSISTANT_SKILL_IDS,
  ASSISTANT_SKILL_TITLES,
  isAssistantSkillId,
  MAX_BATCH_POSTS,
  toolsOfSkill,
  type AssistantSkillId
} from './tool-registry'

/**
 * Robin's skills: the steps for one kind of task, loaded with loadSkill
 * before the task starts. The tools that change something (run, write,
 * approve, publish, change websites) refuse to run until their skill is
 * loaded, so Robin plans with the steps in front of it instead of improvising.
 * Asking questions needs no skill. Which tools a skill unlocks is in the tool
 * registry (./tool-registry.ts); the gate is in ./tool-guard.ts.
 */

export interface AssistantSkill {
  /** One line for the catalog in the instructions. */
  description: string
  instructions: string
}

const CREATE_POSTS = `# Create posts

Follow these steps in order. Every step uses the app's own pipeline: never write a post yourself in the chat.

1. **Goals.** Call listGoals and choose the active goals that fit the request. If none fit, or there are none, say a goal is needed first, link [Goals](/goals), and stop. Posts from an attached file need no goal: see step 2.
2. **Find ideas.** Call startIdeaRun with those goals; pass platform only when the user names one platform. The run researches and writes ideas in the background for a few minutes. Then call pickIdeas with its runId straight away, with count (the number of posts asked for; 3 if they did not say) and formats (the post formats asked for; leave out if they did not say). Do not wait or check on the run yourself: the card shows its progress and then the ideas.
   - Posts from ideas that already exist (the user names them, or asks for their approved ideas): skip the run. Find them with listIdeas and call pickIdeas with their ideaIds.
   - Posts from a file the user attached (a PDF or an image: "posts from this", "turn this deck into posts"): skip the run, and step 1 too when the user did not name a goal. Call ideasFromFile with count (3 if they did not say), request (what they asked the posts to be about, in their words), platform only when they name one, files only when they mean some of the attached files and not the newest, and goalIds only for goals they named or that clearly fit. It reads the file (up to a minute) and returns ideas whose facts are quoted from it; then call pickIdeas with its ideaIds, count and formats. If it says some facts could not be checked (read from an image or a scan), tell the user to check those figures before approving.
3. **The user picks.** pickIdeas returns the ideas and formats the user picked, or that they picked none (then ask what to change, and stop). Never pick for them.
4. **Write posts.** Call writePosts with exactly the picked ideaIds and formats, then waitForPosts with the same ideaIds. Writing takes a minute or two per idea; the card shows it.
5. **Checks.** waitForPosts returns each post with the problems the app's checks found. The checks decide, not you: do not judge a post yourself, and do not call a post ready while it has problems.
   - Posts with problems: call revisePost for each of them, with the instruction "Fix these problems: " and the problems, quoted. The rewrites run in the background, several at once; then call waitForRevisions with their postIds, which returns the problems left. At most two rounds per post; if problems remain, say which, and go on to approval.
6. **Approval.** Call approvePosts once with the posts to approve (at most ${MAX_BATCH_POSTS} on a card; more go on the next card once this one is answered). The card shows each post with what the checks found, and the user approves, asks for a change or leaves out each one; do not ask for a typed confirmation first. Its result says:
   - approved: done.
   - changes: for each, call revisePost with the user's request as the instruction, then waitForRevisions, then approvePosts again with those posts.
   - skipped, or declined (Not now): leave those posts as they are.
7. **Next.** When every post is decided, ask whether to publish or schedule the approved ones (the publish-posts skill), unless the user already said; then load that skill.

**Skills.** The identity's skills are its own rules for the AI (how carousels end, a sign-off, what a blog links to). Its "always on" skills apply by themselves: leave skillIds out. Only when the user asks for particular skills ("use my carousel ending skill", "with the Hinglish rules") call listSkills, find the ones they mean, and pass their skillIds to startIdeaRun, writePosts and revisePost; they are used with the always-on ones. If none matches, say so and link [Skills](/identity/skills).`

const PUBLISH_POSTS = `# Publish posts

1. Only approved posts can be published. Use the posts approved in this chat, or find them with listPosts (status "approved").
2. When: "now", or a date and time in the user's time zone as YYYY-MM-DDTHH:mm. If the user did not say when, ask, and suggest times; for several posts, suggest one a day at a good hour unless they say otherwise.
3. Call publishPosts once with every post and its time (at most ${MAX_BATCH_POSTS} on a card). The card shows each post, the account it goes out on and its time, with Approve; the user can leave posts out, and nothing is published or scheduled until they click. Do not ask for a typed confirmation first.
   - Declined with a reason: change the plan as they ask, and call publishPosts again.
   - A post on a platform that is not connected cannot be published: say so, and link [Settings](/settings).
4. After the card, end with a short summary: for each post, its platform and either "published" with its link or "scheduled" with its time, and anything that failed with the reason.`

const MANAGE_WEBSITES = `# Manage websites

- Add, read again, change or leave out only what the user asks for in this conversation. Use listKnowledgeSources to find a website's sourceId.
- After adding or re-reading, say that the pages appear over the next few minutes. Re-reading has a cooldown of a few minutes.
- To remove a website, call removeKnowledgeSource when the user asks: the app shows them the website and asks them to approve, so do not ask for a typed confirmation first. If they decline, leave it.`

export const ASSISTANT_SKILLS: Record<AssistantSkillId, AssistantSkill> = {
  'create-posts': {
    description:
      'turn a request, or a file the user attached, into posts: ideas from a run or the file, the user picks, the posts are written and checked, and the user approves them',
    instructions: CREATE_POSTS
  },
  'publish-posts': {
    description:
      'publish approved posts now or schedule them, after the user approves the plan',
    instructions: PUBLISH_POSTS
  },
  'manage-websites': {
    description:
      'add, read again, change, leave out or remove the websites in the knowledge base',
    instructions: MANAGE_WEBSITES
  }
}

/** A skill's steps and the tools it unlocks, as loadSkill returns them. */
export function loadedSkill(skill: AssistantSkillId) {
  return {
    skill,
    title: ASSISTANT_SKILL_TITLES[skill],
    instructions: ASSISTANT_SKILLS[skill].instructions,
    tools: toolsOfSkill(skill)
  }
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

/** The skills loaded in these messages (a loadSkill call that ran). */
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
 * The ideas the user picked on a pick card in these messages. Posts are
 * written only for the ideas picked in the chat: the model never decides on
 * its own what to spend a drafting run on.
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
