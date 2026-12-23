import { ASSISTANT_NAME } from '@/lib/assistant/name'

/**
 * What a paid model call was for, as the usage ledger (ai_usage) records it.
 * Plain constants: the schema, the ledger and the usage cards all read them.
 *
 * - runs: a run's research, ideation and drafting (the worker and the
 *   drafting queue);
 * - posts: work on a post after its run: another version, a rewrite, an
 *   image, a carousel; and reading a shared post into the idea for a post
 *   like it ("From a link", whose post is then drafted under runs);
 * - blogs: writing a blog or article, its research, regenerations and
 *   section rewrites (src/lib/ai/pipeline/blog-run.ts);
 * - newsletters: discovering newsletters to subscribe to;
 * - inbox: reading received email and the articles it links to. Anyone who
 *   knows an inbox address can start this work, so it has limits of its own
 *   (see INBOX_SHARE_OF_USER_LIMITS);
 * - identity: setting up an identity and its goals: AI setup, voice and style
 *   analysis, profile insights, knowledge documents, goal suggestions;
 * - help: searching the help pages by meaning (a question asked in the docs
 *   search, see src/docs/semantic-search.ts);
 * - knowledge: keeping the knowledge base up to date: summarising and
 *   embedding the pages a crawl reads (src/lib/knowledge). Scheduled crawls
 *   run without anyone asking, so it has limits of its own (see
 *   KNOWLEDGE_SHARE_OF_USER_LIMITS);
 * - agent: Kavi, the content assistant (src/lib/assistant/agent.ts): its
 *   own model calls and the searches its tools make. The runs, posts and
 *   rewrites it starts are charged as runs and posts, as from the app's
 *   pages. The in-app AI Copilot, removed on 2026-12-04, and the knowledge
 *   chat Kavi grew out of wrote their rows under this source too;
 * - unscoped: a call made outside any of those. Something to fix: every
 *   caller should say what it spends for (see withAiSpend).
 */
export const AI_SPEND_SOURCES = [
  'runs',
  'posts',
  'blogs',
  'newsletters',
  'inbox',
  'identity',
  'help',
  'knowledge',
  'agent',
  'unscoped'
] as const

export type AiSpendSource = (typeof AI_SPEND_SOURCES)[number]

export const AI_SPEND_SOURCE_LABELS: Record<AiSpendSource, string> = {
  runs: 'Runs',
  posts: 'Post editing',
  blogs: 'Blogs & articles',
  newsletters: 'Newsletter discovery',
  inbox: 'Inbox',
  identity: 'Identity & goals',
  help: 'Docs search',
  knowledge: 'Knowledge base',
  agent: ASSISTANT_NAME,
  unscoped: 'Other'
}

/** The spending limit looks back this far: a rolling window, not a calendar month. */
export const SPEND_LIMIT_WINDOW_DAYS = 30

/** The daily limits look back this far: any 24 hours, not a calendar day. */
export const DAILY_LIMIT_WINDOW_HOURS = 24

/**
 * Received email starts AI work that its owner did not ask for, and anyone
 * who knows an inbox address can send it. So inbox work stops when its owner
 * has spent this share of their 30-day or daily limit: a flood of email can
 * use up at most this much, and the rest is kept for work the owner starts.
 * Each identity's inbox also has a daily limit of its own
 * (AI_INBOX_DAILY_LIMIT_USD).
 */
export const INBOX_SHARE_OF_USER_LIMITS = 0.8

/**
 * Scheduled crawls refresh the knowledge base without anyone asking, so
 * knowledge work stops when its owner has spent this share of their 30-day
 * or daily limit, and each identity's knowledge work also has a daily limit
 * of its own (AI_KNOWLEDGE_DAILY_LIMIT_USD). Pages read past it are kept
 * with a summary written without AI, and are embedded the next day.
 */
export const KNOWLEDGE_SHARE_OF_USER_LIMITS = 0.5
