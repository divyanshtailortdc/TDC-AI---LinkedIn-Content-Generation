import { isCasualStyle, type ContentStyle } from '@/lib/formats'

/**
 * How a post gets found beyond the feed: in the platform's own search, in
 * search engines (SEO), and in the answers AI assistants give and cite (AEO,
 * GEO). The same habits serve all three: the topic named in the words people
 * use, one line that states the point on its own, and named, sourced facts.
 * Each platform adds how its own search works (PlatformInfo.discovery).
 *
 * The voice always wins: these never justify a stiff sentence or a repeated
 * keyword. Blogs have their own, fuller rules (../blog-drafting/prompt.ts).
 */

const PROFESSIONAL = `- The voice comes first. Never trade a natural sentence for a keyword.
- Name the topic early, in the hook or the first lines, in the plain words this reader would type into a search box or ask an AI assistant ("customer churn", "hiring your first engineer"): not jargon, not the author's internal names, not a string of keywords.
- Give the post one line that states its main point on its own: its subject named (never just "this" or "it"), the claim said plainly, with its figure and source when it has one. Someone could quote that line, or an AI answer could lift it, without the rest of the post.
- At first mention, name people, companies, tools and places in full, with a few words on what they are when this reader may not know; then keep one name for each. Spell names as the evidence does.
- Where it fits the voice, put the problem the way people ask about it ("why does…", "how do you…") and answer it in the post.
- Say the main phrase once or twice, only where it reads naturally. Never repeat a keyword for search, never list keywords, never stack synonyms.
- Hashtags, when the post has them, name the topic and the reader's field in words people search or follow (#CustomerRetention, #B2BMarketing), never generic ones (#Business, #Success, #Motivation, #Innovation).`

const CASUAL = `- The joke, the moment or the story comes first. Never trade a natural line for a keyword.
- Say what the post is about (the dish, the place, the skill, the product, the trend) in plain words people search or follow, early, in a line that still sounds like the author.
- Hashtags, when the post has them, name the subject and the community it is for, never generic ones (#Love, #InstaGood, #Viral, #FYP).
- Never stuff keywords or hashtags into the text.`

/** The findability rules for a style: lighter for a casual or fun platform. */
export function findabilityRules(style: ContentStyle): string {
  return isCasualStyle(style) ? CASUAL : PROFESSIONAL
}
