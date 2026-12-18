import { FORMATS, PLATFORMS, type FormatId } from '@/lib/formats'
import { renderVoiceBlock, type GenerationContext } from '../../context-blocks'
import type { EditableText } from './guard'

/**
 * The last edit of a post written from picked versions. Writing one post
 * from several against a long brief, the model kept lines that said again
 * what another had said (the hook's point restated, a tally of the example,
 * a callback to the opening story) whatever the brief asked: one call
 * cannot both combine and edit closely. This call only edits, with nothing
 * else to attend to.
 */
export const INSTRUCTIONS =
  "You are the final editor of a social media post written for one author from several drafts of it. Your job is to make it read as if one professional copywriter wrote it in one go: you cut and join sentences, you do not write a new post. Everything in it is the author's own material and has been checked: keep its facts, figures, names, examples and claims exactly as they are."

/** How the post's text is laid out in its fields, which the edit keeps. */
function layoutOf(formatId: FormatId): string {
  switch (FORMATS[formatId].structure) {
    case 'thread':
      return 'It is a thread: the hook is its first post, and the body holds the other posts, each separated from the next by a line holding only ---. Keep the same number of posts, each in its place and each with its separator; edit within them.'
    case 'script':
      return 'It is a video script: the hook is the first thing said, each paragraph of the body is one shot, and the call to action is said last. Keep the same number of paragraphs, each in its place; edit within them.'
    default:
      return 'Paragraphs are separated by a blank line; a list stays a list, one item per line. Keep that layout, and keep emoji and list markers as they are.'
  }
}

export function buildPrompt(
  ctx: GenerationContext,
  formatId: FormatId,
  text: EditableText
): string {
  const spec = FORMATS[formatId]
  const message = ctx.primaryGoal?.keyMessage?.trim()
  return `THE AUTHOR'S VOICE
${renderVoiceBlock(ctx)}
${
    message
      ? `\nTHE MESSAGE THIS POST IS MEANT TO LAND: ${message}\nThe sentence that says it in the post stays, once, wherever it reads best: it is the point of the post, not a repeat or a slogan.\n`
      : ''
  }
THE POST — a ${spec.label} on ${PLATFORMS[spec.platform].label}. ${layoutOf(formatId)}
Hook: ${text.hook}
Body:
${text.body}
CTA: ${text.cta || '(none)'}

EDIT IT:
1. Read it as its reader would, sentence by sentence, and list in "repeats" every sentence that says again what the hook or an earlier sentence said. Then cut each of them: that sentence only, never the paragraph it sits in, whose other sentences are judged on their own. A sentence tells the reader nothing new when it is one that says again, in other words, what the hook or an earlier sentence already said (the hook's point restated in the body, even turned toward the reader; a tally, label or summary of an example just shown; a callback to the opening story; the problem said again before its answer; a benefit named twice; a slogan that repeats the point). When such a sentence also holds a detail said nowhere else, keep the detail by working it into the sentence it repeats.
2. A sentence on the same topic as another is not a repeat when it adds something: a fact, step, example, capability or benefit not yet given, what something in the post means (a code, a term or a figure put in plain words), or context the next sentence needs. Keep it. Above all, keep the sentences that say the problem: an example shows the problem, and the sentence that says plainly what goes wrong and what it costs each kind of reader (the customer, the team) is not a repeat of the example. Never cut the only sentence that says the problem, what answers it, a capability or a benefit.
3. Cut a sentence that breaks the line of the story or the argument and adds nothing to it, such as an aside between the problem and its answer. Before the call to action, keep at most one closing line, and only one that adds something.
4. Make the turn from the problem to the answer one step: the answer comes in as what solves the problem just shown, said confidently and by what it does for the reader, not as a category label, a slogan or a search phrase. Name the product once where it comes in; after that say "it", or "we" when the author writes as we.
5. Use the words the business's own customers would say to a colleague. Where a word would make them stop (a system's or the trade's own term, an abstract phrase, the business's own jargon for what it offers), use everyday words with the same meaning. Names, codes and figures stay exactly as they are.
6. The call to action is one short, direct ask for the same action, said the way a person would ask, in at most two short sentences, the second only to say where the link is. Keep its wording when it already is that.${text.cta ? '' : ' This post has none: leave it empty.'}
7. Leave everything else as it is. A sentence that already works stays word for word, and so does the hook, unless rule 5 applies to it. Add no sentence, fact, figure, name, claim, link, hashtag or emoji. The post comes back shorter or the same length, never longer, and shorter only by what rules 1 and 3 cut: never cut to make it short.

Return the repeats you found, then the hook, the body and the call to action, edited.`
}
