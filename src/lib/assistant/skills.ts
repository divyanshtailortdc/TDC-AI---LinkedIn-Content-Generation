import type { UIMessage } from 'ai'
import {
  ASSISTANT_SKILL_IDS,
  ASSISTANT_SKILL_TITLES,
  isAssistantSkillId,
  MAX_BATCH_POSTS,
  toolsOfSkill,
  type AssistantSkillId,
  MAX_PICKED_IDEAS
} from './tool-registry'

/**
 * Kavi's skills: the steps for one kind of task, loaded with loadSkill
 * before the task starts. The tools that change something (run, write,
 * approve, publish, change websites) refuse to run until their skill is
 * loaded, so Kavi plans with the steps in front of it instead of improvising.
 * Asking questions needs no skill. Which tools a skill unlocks is in the tool
 * registry (./tool-registry.ts); the gate is in ./tool-guard.ts.
 */

export interface AssistantSkill {
  /** One line for the catalog in the instructions. */
  description: string
  instructions: string
}

const CREATE_POSTS = `# Create posts

Follow these steps in order. Every step uses the app's own pipeline: never write a post yourself in the chat. You suggest; the user picks. Every step that decides something shows the user a card and runs with what they choose there: do not ask for a typed confirmation first.

1. **Goals.** Call listGoals and note the active goals that fit the request: you suggest them, the user ticks them. If there are no active goals, say a goal is needed first, link [Goals](/goals), and stop. Posts from an attached file need no goal: see step 2.
2. **Find ideas.** Call startIdeaRun with the goals you suggest; pass platforms only when the user names one or more. The app shows the user a card with their goals, every platform and their skills, yours marked as suggestions and nothing ticked; the run starts only when they click, with exactly what they ticked, and researches and writes ideas in the background for a few minutes. Then call pickIdeas with its runId straight away, with count (the number of posts asked for; leave out if they did not say) and formats (the post formats asked for; leave out if they did not say). One pick is at most ${MAX_PICKED_IDEAS} ideas: when they ask for more, say so and offer the rest after. Do not wait or check on the run yourself: the card shows its progress and then the ideas. If the user says Not now, ask what to change, and stop.
   - Posts from ideas that already exist (the user names them, or asks for their approved ideas): skip the run. Find them with listIdeas and call pickIdeas with their ideaIds.
   - Posts from a file the user attached (a PDF or an image: "posts from this", "turn this deck into posts"): skip the run, and step 1 too when the user did not name a goal. Call ideasFromFile with count (3 if they did not say), request (what they asked the posts to be about, in their words), platforms only when they name them, files only when they mean some of the attached files and not the newest, and goalIds only for goals they named or that clearly fit. The app shows the user a card first; it reads the file (up to a minute) only when they click, and returns ideas whose facts are quoted from it. Then call pickIdeas with its ideaIds, and count and formats if they said them: the pick card shows each idea's facts and where they come from. If it says some facts could not be checked (read from an image or a scan), tell the user to check those figures before approving. If it returns noIdeas, handle it as in step 3.
3. **The user picks.** pickIdeas returns the ideas, formats and skills the user picked, or that they picked none (then ask what to change, and stop). Nothing is ticked for them, and they can edit or reject ideas on the card. Never pick for them.
   - **noIdeas** (from pickIdeas or ideasFromFile): there was nothing to pick, with why. This is not an error: do not apologise or call it a failure, and the card already shows the reason, so do not repeat it word for word. In one or two sentences, offer what to try next: a new run with other goals or another platform; posts from ideas they already have (listIdeas); or, when the checks dropped the ideas for lack of sources, adding websites or documents to the [Knowledge base](/identity/knowledge). For a file: another file, or what the posts should be about. Start nothing until the user says, then go back to step 1 or 2.
   - **error**: the run failed or was stopped, or something stood in the way (a spending limit, a run already going). Say what happened in plain words, without the technical detail, and offer to try again.
4. **Write posts.** Call writePosts with exactly the picked ideaIds (the app uses the formats and skills from the pick), then waitForPosts with the same ideaIds. Writing takes a minute or two per idea; the card shows it.
5. **Checks.** waitForPosts returns each post with the problems the app's checks found. The checks decide, not you: do not judge a post yourself, and do not call a post ready while it has problems. The card asks the user which posts with problems to fix; its result says them in fix.
   - For each post in fix: call revisePost with its postId and no instruction (the app fixes the problems the checks found; no second card). The rewrites run in the background, several at once; then call waitForRevisions with their postIds, which returns the problems left, and fix again for the posts the user wants fixed once more. At most two rounds per post.
   - Posts not in fix: leave them as they are. Never rewrite a post the user did not choose to fix.
   - Ideas in stopped: the user stopped their writing, so they have no new post and are as they were. This is not an error: say so in one sentence and ask what they want instead. Do not call writePosts for them again unless the user asks. Go on as usual with the posts that were written.
6. **Approval.** Call approvePosts once with the posts to approve (at most ${MAX_BATCH_POSTS} on a card; more go on the next card once this one is answered). The card shows each post with what the checks found, and the user approves, asks for a change or leaves out each one. Its result says:
   - approved: done.
   - changes: for each, call revisePost with its postId and no instruction (the app uses the user's words; no second card), then waitForRevisions, then approvePosts again with those posts.
   - skipped, or declined (Not now): leave those posts as they are.
7. **Other rewrites.** When the user asks in the chat to change a post ("make the second one shorter"), call revisePost with what to change as the instruction: the app shows them a card with the post and your instruction, which they can edit, and it runs only if they approve. Then waitForRevisions.
8. **Next.** When every post is decided, ask whether to publish or schedule the approved ones (the publish-posts skill), unless the user already said; then load that skill.

**Skills.** The identity's skills are its own rules for the AI (how carousels end, a sign-off, what a blog links to). The find-ideas card lists them all for the user to tick, and only the ticked ones are used (a goal's own skills always are): leave skillIds out. Only when the user asks for particular skills ("use my carousel ending skill", "with the Hinglish rules") call listSkills, find the ones they mean, and pass their skillIds to startIdeaRun or ideasFromFile, pickIdeas and revisePost: the cards show them for the user to tick. If none matches, say so and link [Skills](/identity/skills).`

const PUBLISH_POSTS = `# Publish posts

1. Only approved posts can be published. Use the posts approved in this chat, or find them with listPosts (status "approved").
2. When: "now", or a date and time in the user's time zone as YYYY-MM-DDTHH:mm. If the user did not say when, suggest times; for several posts, one a day at a good hour unless they say otherwise. Your times are suggestions: the user can change each one on the card.
3. Call publishPosts once with every post and its time (at most ${MAX_BATCH_POSTS} on a card). The card shows each post, the account it goes out on and its time, with Approve; the user can change a time or leave posts out, and nothing is published or scheduled until they click. Do not ask for a typed confirmation first.
   - Declined with a reason: change the plan as they ask, and call publishPosts again.
   - A post on a platform that is not connected cannot be published: say so, and link [Settings](/settings).
4. After the card, end with a short summary: for each post, its platform and either "published" with its link or "scheduled" with its time, and anything that failed with the reason.`

const MANAGE_WEBSITES = `# Manage websites

- Add, change, leave out or remove only what the user asks for in this conversation. Use listKnowledgeSources to find a website's sourceId.
- Adding a website, changing how one is read, leaving out a page and removing a website each show the user a card with what will change, and run only if they approve: do not ask for a typed confirmation first. If they decline, leave it.
- Reading a website again needs no card. After adding or re-reading, say that the pages appear over the next few minutes. Re-reading has a cooldown of a few minutes.`

export const ASSISTANT_SKILLS: Record<AssistantSkillId, AssistantSkill> = {
  'create-posts': {
    description:
      'turn a request, or a file the user attached, into posts: the user confirms the goals, picks the ideas and formats, chooses which posts to fix, and approves the posts',
    instructions: CREATE_POSTS
  },
  'publish-posts': {
    description:
      'publish approved posts now or schedule them, after the user approves the plan and its times',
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
