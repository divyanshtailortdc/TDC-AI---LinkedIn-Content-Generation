/**
 * The habits that make a post read as machine-written, for every drafting
 * prompt on every platform and style (a LinkedIn post, its X version, a post
 * from uploaded media), so all of them are held to the same standard.
 * run-linter's ai_cliche and template_rhythm checks look for the same habits
 * in what comes back (src/lib/lint/writing-rules.ts).
 */
export const NATURAL_WRITING_RULES = `- Write like a person, not a template. Leave out the habits that mark a post as machine-written: fake-suspense reveals ("The result?", "The catch?", "Here's why:", "Spoiler:", "Plot twist:"), orders to reread ("Let that sink in.", "Read that again."), one- or two-word lines for drama ("Simple." "Game over."), "No X. No Y. No Z." runs, a list of three in sentence after sentence, stacked rhetorical questions, "Let's dive in", and a closing line that would fit any post.
- No stock AI vocabulary unless the author's own posts use it: delve, landscape, navigate, unlock, harness, seamless, game-changer, elevate, foster, pivotal, crucial, realm, tapestry, testament, cutting-edge, "in today's fast-paced world", "it's important to note". Use the plain word a person would say.
- Concrete nouns and verbs over adjectives. Contractions and everyday words where the voice allows them. Sentences of different lengths, the way people actually talk.`
