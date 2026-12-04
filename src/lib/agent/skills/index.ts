import {
  AGENT_WORKFLOW_SKILL_SLUGS,
  type AgentWorkflowSkillSlug
} from '../constants'

export interface AgentWorkflowSkill {
  slug: AgentWorkflowSkillSlug
  name: string
  description: string
  enablesTools: readonly string[]
  instructions: string
}

export const AGENT_WORKFLOW_SKILLS: Record<
  AgentWorkflowSkillSlug,
  AgentWorkflowSkill
> = {
  'content-strategy': {
    slug: 'content-strategy',
    name: 'Content Strategy & Ideation',
    description:
      'Managing goals, starting/stopping background ideation runs, reviewing idea scorecards, and curating ideas.',
    enablesTools: [
      'suggestGoals',
      'saveGoal',
      'deleteGoal',
      'startIdeationRun',
      'stopIdeationRun',
      'decideIdeas',
      'deleteIdeas'
    ],
    instructions: `# Content Strategy & Ideation Playbook

1. **Before starting an ideation run (\`startIdeationRun\`):**
   - Inspect active goals first (\`listGoals\`) and verify no run is already active for this identity (\`getIdentityOverview\` or \`getRunStatus\`). The database enforces one active run per identity.
   - If the user names a platform (e.g., LinkedIn, X), pass \`channel\`; otherwise omit it to ideate across all enabled formats.
   - Do **not** manually call \`searchKnowledgeBase\` right before \`startIdeationRun\`: the background run pipeline already performs knowledge retrieval, web/trend research, goal-fit scoring, and semantic deduplication.
   - \`startIdeationRun\` returns immediately while research and ideation run in the background (1–10 min). Explain that the progress card tracks it live and summarize once ideas arrive.
2. **Reviewing and selecting ideas (\`listIdeas\`, \`decideIdeas\`):**
   - Present proposed ideas with their \`score\`, \`goalFitScore\`, \`goalTitles\`, \`hook\`, and \`formatFit\` so the user can pick winners cleanly.
   - When the user rejects an idea for a reason, pass \`reason\` to \`decideIdeas\` so future runs learn from \`feedback\`.
   - Deleting ideas (\`deleteIdeas\`) or goals (\`deleteGoal\`) is **critical** and pauses for explicit confirmation.`
  },
  'post-writing': {
    slug: 'post-writing',
    name: 'Post Drafting, Linting & Revisions',
    description:
      'Queueing post drafts from approved ideas, resolving linter issues, rewriting copy, and regenerating post images or carousels.',
    enablesTools: [
      'startDrafting',
      'updatePostText',
      'regeneratePost',
      'regeneratePostMedia'
    ],
    instructions: `# Post Drafting, Linting & Revisions Playbook

1. **Starting drafts (\`startDrafting\`):**
   - Only \`approved\` ideas (or \`drafted\` ideas adding new missing platforms) can be drafted. If an idea is still \`proposed\`, ask the user or approve it first with \`decideIdeas\` after loading \`content-strategy\`.
   - Always pass the user's requested \`formats\` (must be enabled in Preferences, except video Shorts/Reels).
   - Never write full multi-platform posts manually in chat to save them—delegate to \`startDrafting\`, which executes the grounded \`post-drafting\` / \`variant-drafting\` skills, deterministic \`runLinter\`, automatic 1x revision pass, and brand media/carousel generation in the background.
2. **Editing & regenerating (\`getPostDetail\`, \`updatePostText\`, \`regeneratePost\`):**
   - Read \`getPostDetail\` before editing so you see existing \`lintFindings\`, \`charCount\`, and publication lock state.
   - Published posts and posts marked as posted are **locked** (\`assertPostChangeable\`) and cannot be edited or regenerated.
   - Prefer surgical \`updatePostText\` for small wording/length fixes (deterministic linter re-runs at \$0 AI cost). Use \`regeneratePost\` with a focused \`instruction\` when the user wants a full AI rewrite.
   - Never invent numbers, metrics, URLs, or claims not grounded in the idea's evidence or identity offerings.`
  },
  'platform-rules': {
    slug: 'platform-rules',
    name: 'Platform Rules & Approval Readiness',
    description:
      'Platform character limits, link placement, media requirements, adding sibling platform versions, and pre-approval checks.',
    enablesTools: ['addPlatformVersion', 'approvePost'],
    instructions: `# Platform Rules & Approval Readiness Playbook

1. **Platform constraints enforced in code:**
   - **X (\`x.post\`, \`x.thread\`):** Hard 280-character cap per tweet and per reply. \`approvePost\` blocks any X post exceeding 280 characters. Always inspect \`getPostDetail\` or \`updatePostText\` to confirm \`lintFindings\` pass before requesting \`approvePost\`.
   - **LinkedIn (\`linkedin.post\`):** Target ~1,300 chars (max 3,000), ~200-char fold before "...see more". External links default to \`firstComment\` unless goal \`linkStrategy\` is \`body\`. Note that Buffer only sends LinkedIn first comments on paid Buffer plans.
   - **Instagram (\`instagram.caption\`, \`instagram.reel\`):** Requires an active image, carousel, or recorded video before publishing (\`NEEDS_IMAGE\`). Instagram's first comment field is treated as a link-in-bio note, not an API reply.
   - **Threads (\`threads.post\`), Facebook (\`facebook.post\`, \`facebook.reel\`), YouTube (\`youtube.short\`):** First comments are sent via Buffer for \`x\`, \`threads\`, and \`facebook\`.
2. **Adding platform variants (\`addPlatformVersion\`):**
   - Derives a sibling format from the same \`ideaId\` while preserving approved facts and avoiding identical opening hooks.
3. **Approving posts (\`approvePost\`):**
   - \`approvePost\` is a **critical** action requiring explicit user confirmation in chat.`
  },
  publishing: {
    slug: 'publishing',
    name: 'Calendar Planning & Buffer Publishing',
    description:
      'Setting calendar planned dates, publishing now or scheduling through Buffer, cancelling queued publications, and deleting posts.',
    enablesTools: [
      'planPostSchedule',
      'publishOrSchedulePost',
      'cancelPublication',
      'deletePost'
    ],
    instructions: `# Calendar Planning & Buffer Publishing Playbook

1. **Planning vs. Publishing:**
   - \`planPostSchedule\` only sets \`plannedFor\` (YYYY-MM-DD) on the content calendar. It does **not** publish unless Buffer auto-publishing is enabled in Settings → Integrations.
   - \`publishOrSchedulePost\` creates a real Buffer publication (\`now\` or \`schedule\` at an exact ISO timestamp >= 1 minute in the future).
2. **Pre-flight checks before \`publishOrSchedulePost\`:**
   - Confirm the draft is \`approved\` (\`getPostDetail\`). If it is \`awaiting_review\`, load \`platform-rules\` and request \`approvePost\` first.
   - Confirm the target platform's Buffer connection is \`connected\` via \`getIdentityOverview\`. If disconnected or expired, direct the user to Settings → Integrations.
   - Never guess \`confirmedNotPublished = true\`: if a previous publication failed with \`unknown_outcome\`, tell the user to check their social profile first and confirm explicitly before retrying.
3. **Critical confirmation rule:**
   - \`publishOrSchedulePost\`, \`cancelPublication\`, and \`deletePost\` are **critical** actions that pause for explicit user approval with exact target details (platform, scheduled time, or platform deletion).`
  }
}

export function isAgentSkillSlug(
  value: unknown
): value is AgentWorkflowSkillSlug {
  return (
    typeof value === 'string' &&
    (AGENT_WORKFLOW_SKILL_SLUGS as readonly string[]).includes(value)
  )
}

export function getAgentSkill(
  slug: AgentWorkflowSkillSlug
): AgentWorkflowSkill {
  return AGENT_WORKFLOW_SKILLS[slug]
}

export function cleanLoadedSkills(value: unknown): AgentWorkflowSkillSlug[] {
  if (!Array.isArray(value)) return []
  return Array.from(new Set(value.filter(isAgentSkillSlug)))
}

export function renderAgentSkillCatalog(): string {
  return AGENT_WORKFLOW_SKILL_SLUGS.map(slug => {
    const s = AGENT_WORKFLOW_SKILLS[slug]
    return `- \`${s.slug}\`: ${s.description} (unlocks: ${s.enablesTools.join(', ')})`
  }).join('\n')
}
