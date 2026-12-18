import { hashtagLine } from '@/lib/formats/text'

/**
 * Generate from versions: the reviewer picks one or more versions of a post
 * and one new version is written from them. Every rewrite prompt (a post
 * from an idea on any platform, or a post made from uploaded media) shows
 * them in place of the current version, through this.
 *
 * The versions are drafts, often edited by hand or pasted from elsewhere,
 * so they are shown as material, not as finished text: the model is told
 * what in them is not part of a post, and how one post is made of them.
 * They reach it already tidied (loadPickedVersions), and what it writes is
 * tidied as every post is (~/lib/post-tidy).
 */

/** One picked version's text, as a prompt shows it. */
export type PickedVersion = {
  number: number
  hook: string
  body: string
  cta?: string | null
  payload?: Record<string, unknown> | null
  hashtags?: string[] | null
  firstComment?: string | null
}

/**
 * What a revision pass needs of Generate from versions: the versions the
 * draft it fixes was written from, and what the reviewer asked of them.
 * Without them the pass sees only the brief, and puts back what the
 * versions were picked for.
 */
export type FromVersions = {
  versions: readonly PickedVersion[]
  instruction: string | null
}

/** The versions a rewrite was asked to write from, if any: a revision pass of it keeps to them. */
export const fromVersionsOf = (
  regenerate: { versions?: readonly PickedVersion[]; instruction: string | null } | undefined
): FromVersions | undefined =>
  regenerate?.versions?.length
    ? { versions: regenerate.versions, instruction: regenerate.instruction }
    : undefined

/** Said to the revision pass of a draft written from picked versions. */
export const REVISE_FROM_VERSIONS =
  ' It was written from the versions picked above: keep what it took from them, and change only what the checks need.'

/**
 * The first line of a drafting brief whose post is written from picked
 * versions, in place of "Write the post for this idea": the idea is then
 * the post's background, the versions its material. The brief also leaves
 * out its asks to open and illustrate differently from the author's recent
 * posts, which would pull the new version away from the versions.
 */
export const fromVersionsTask = (what: string) =>
  `Write a new version of this ${what} from the versions of it picked below. The idea is its background (what it is about, for whom and why); what it says comes from the versions, which you may use as you use the evidence.`

/**
 * Over the idea in a brief written from picked versions. The idea's opening
 * and argument are what its first version was written from: shown as a brief,
 * they made the new version follow that one, so they are shown as background,
 * and its opening concept is left out.
 */
export const IDEA_AS_BACKGROUND =
  "THE IDEA BEHIND IT — background only: what the post is about, for whom and why. Its wording and its order are not the post's; those come from the versions picked below."

/** The words a version keeps in its payload: a video's caption, title and on-screen text. */
function payloadTexts(payload: Record<string, unknown> | null | undefined): string[] {
  if (!payload) return []
  const shots: unknown[] = Array.isArray(payload.shots) ? payload.shots : []
  const onScreen = shots.map(shot =>
    shot && typeof shot === 'object' ? (shot as Record<string, unknown>).onScreenText : null
  )
  return [payload.caption, payload.title, ...onScreen].filter(
    (text): text is string => typeof text === 'string' && text.trim().length > 0
  )
}

/**
 * A picked version's words as one text, for the checks that ask where a
 * figure or a link in the new version came from: these are the author's.
 * All of them: a link typed in a first comment, or a video's caption (which
 * holds a script's text), is the author's as much as the body is.
 */
export const pickedVersionText = (
  version: Pick<PickedVersion, 'hook' | 'body'> &
    Partial<Pick<PickedVersion, 'cta' | 'firstComment' | 'payload'>>
) =>
  [version.hook, version.body, version.cta, version.firstComment, ...payloadTexts(version.payload)]
    .filter(Boolean)
    .join('\n')

/** A version's hashtags as a field of their own, for prompts whose post shape has none. */
export const hashtagField = (tags: readonly string[] | null | undefined): string =>
  `Hashtags: ${hashtagLine(tags ? [...tags] : []) || '(none)'}`

/**
 * What a version may hold that is not part of its post. Named by kind, not
 * listed phrase by phrase: the model is to tell a reader's words from
 * everything else, whatever form it takes.
 */
const NOT_THE_POST =
  'The versions are drafts, some edited by hand or pasted from elsewhere, so they may hold text that is not part of the post: notes or instructions to whoever edits it, labels and headings over its parts, options offered side by side ("Alternative CTA", "Option 2"), words copied from the editing app\'s buttons, and the call to action or hashtags typed into the body. Only the words meant for the post\'s readers are material; leave everything else out. The labels starting lines below ("Hook:", "Body:", "CTA:", "Hashtags:" and the like) name the post\'s fields and are never part of its text.'

/**
 * How one post is made from several, whatever its platform. Merged texts
 * followed one version and patched the others in, said one idea twice in
 * different words, and ended on lines that told the opening story again:
 * so the model first works out what the versions say, idea by idea, plans
 * which paragraph says each, and builds the post from that, in one order.
 */
const combineRules = (what: string) => [
  `- First read every version through: what the ${what} is about, who it is for and what it asks of them. Then work out each distinct thing the versions say (a fact, figure, example, story, product capability, benefit, step or quote). Two versions say the same thing when they mean the same, however differently they word it: that is one thing, to be said once, in the plainest of their wordings that is still exact. A line that restates, sums up, tallies or recalls something already said is not a distinct thing, whatever its wording.`,
  `- Plan the paragraphs before you write: each paragraph gets one job, in this order: the hook; the versions' example or story; the problem it shows, said plainly: what goes wrong, and for each kind of reader it affects, what it costs them; what answers it (the product, the method or the insight); what changes for the reader; then the call to action. The example shows the problem and does not replace saying it: the sentence that says what the example means for the reader is not a repeat of it. Give each distinct thing to exactly one paragraph, the one whose job it serves. A format with its own shape (a thread, a script, slides) keeps that shape and this order within it.`,
  `- The hook is the strongest opening among the versions, kept close to its wording. When the ${what} tells a story or follows one example, keep the opening that starts it: the rest is built on it.`,
  `- Build the ${what} from those things, not from any one version: the first version is not the base, and none is. Where one version has what the others lack (a capability, a concrete benefit, a clearer ask), bring it in. Don't follow one version and patch the others in, and don't copy a version's paragraph as it stands when another says part of it better. Keep every distinct fact, figure, example, capability and benefit, and the problem as the versions explain it; only when the length rules leave no room, drop the weakest example or a minor detail, never what the ${what} rests on.`,
  `- Join the parts by what they mean, so it reads as one piece written in one go: each paragraph says something the ones before it did not, and leads into the next, the problem into what answers it and that into what the reader gets. No line that only announces what comes next or sums up what was just said.`
]

/** What every version written from picked ones keeps to, one picked or several. */
const WRITING_RULES = [
  "- What the post says comes from the versions: their points, facts, figures, names, quotes, examples and steps, and what the author says they did or found. The facts, figures, names and quotes are kept exactly and every point keeps its meaning; the wording around them is yours to choose. The versions are this post's own earlier texts, written for it or by the reviewer, so under the truth rules above they count as the author's own details. Add no example, scene, step, figure or claim that no version has: the rules above on examples and openings are for choosing among the versions' material, not for adding to it.",
  '- Every sentence adds something: a fact, step, example or benefit not yet given, or the turn from one part to the next. A sentence that says again what the hook or an earlier sentence said, in any words, is cut or merged into the one it repeats: the problem restated before its answer, a tally or label of the example just shown, a callback to the opening story, a benefit named twice, a closing slogan that restates the point. End the body once: at most one closing line before the call to action, and only one that adds something new.',
  "- Name the product, company or person where they first come in. After that, say \"it\", or \"we\" when the voice writes as we, and use the name again only where a sentence would be unclear without it, never twice in one paragraph. The rules above on being found are met by sentences the post has anyway: the sentence that brings in the product or makes the main point is the one that names it and states the point, not one more added for it, and the search phrase goes only where a person would say it.",
  "- Write in the words this post's readers use: the words the business's own customers would say to a colleague. A term from how systems store or label things, a trade's back-office word, or an abstract phrase gives way to everyday words with the same meaning: the words another version uses for it, or the words these readers would use themselves. That holds for the author's own descriptions of what they offer too. Keep a technical term only when the readers use it too (a post for engineers about their own tools). Names stay as they are (the product's, a named feature's, a person's, a place's), and so does every figure; a description is not a name, even the author's own.",
  '- The length the rules above give is the most it may run, not a length to reach: the post is as long as its distinct material, said once, needs. Never add a sentence, or keep a repeat, to make it longer, and never cut a sentence that adds something to make it shorter.',
  "- Don't rewrite for the sake of it: a sentence that already keeps every rule here (plain, says something no other line says, in the author's voice) stays as it is, apart from what joining it to the rest needs. Change wording to remove a repeat, to make it plain or to make it flow.",
  '- Lay it out as the rules above ask for this format: where it has paragraphs, short ones with a blank line between them; a list only where the content is a list, one item per line, every item in the same form; emoji only where the versions use them, the same way throughout.',
  "- The call to action is one short, direct ask in the author's voice: one thing to do (or one question to answer), in at most two short sentences, the second only to say where the link is. Take the clearest ask among the versions and keep its wording where it already is short, direct and said the way a person would ask; never a chain of steps (\"sign up, then ...\"). The goal's action above is what to ask for, not words to copy. It is said once, in the call to action, not in the body as well. Hashtags go in the hashtags only, never in the text, chosen from the versions' tags within the hashtag rules above.",
  '- It is ready to publish as it is: nothing about the versions or how this one was made, no notes, no labels, no options to choose from.'
]

/**
 * Asked after the versions, last before the answer. Read before several
 * long versions, the rules lost out to them: merged texts kept one
 * version's lines, with its repeats and its words. Each check here names
 * a rule above that the text can be read against.
 */
const finalChecks = (what: string, several: boolean) => [
  `BEFORE YOU ANSWER, read your ${what} sentence by sentence against the rules above and fix what fails:`,
  '- A sentence that adds nothing new: it says again, in any words, what the hook or an earlier sentence said, tallies or labels what was just shown, calls back to the opening story, or is there only to fill the length. Cut it, or merge it into the sentence it repeats.',
  '- A paragraph whose job another paragraph already does: merge the two.',
  '- A part missing: the problem the example shows, said plainly for the readers it affects, or what answers it, or what changes for the reader. Say it, from the versions.',
  '- More than one closing line before the call to action: keep at most one, and only if it adds something new; the call to action can follow the benefits directly.',
  '- A name repeated where "it" or "we" would be clear, or a search phrase placed where a person would not say it: put it right.',
  "- A word these readers would stop at or have to look up (a system's or the trade's own term, an abstract phrase): use the everyday words a version or the reader would use, with the same meaning.",
  ...(several
    ? [
        `- A fact, figure, capability or benefit that a version gives and your ${what} does not: put it in, once, in the paragraph whose job it serves, unless the length rules leave no room.`
      ]
    : []),
  '- A call to action longer than one short ask, or said in the body as well: shorten it to one ask.'
]

/**
 * What to write from the picked versions, each shown by `render` as the
 * prompt shows a post, then what the reviewer asked for, if anything.
 * `what` names the post ("post", "thread", "Instagram post").
 */
export function pickedVersionsPrompt<V extends PickedVersion>(
  versions: readonly V[],
  what: string,
  render: (version: V) => string,
  instruction: string | null | undefined
): string {
  const asked = instruction?.trim()
  const several = versions.length > 1
  const task = several
    ? `The reviewer picked ${versions.length} versions of this ${what} and wants one new ${what} written from them, following every rule above.`
    : `The reviewer picked an earlier version of this ${what} and wants a new version written from it, following every rule above: keep what works in it and improve the rest. Don't give it back unchanged.`
  return [
    task,
    '',
    NOT_THE_POST,
    '',
    'How to write it:',
    ...(several ? combineRules(what) : []),
    ...WRITING_RULES,
    '',
    several ? 'THE VERSIONS PICKED' : 'THE VERSION PICKED',
    ...versions.map(v => `--- Version ${v.number} ---\n${render(v)}`),
    ...(asked
      ? [
          '',
          'WHAT THE REVIEWER WANTS FROM THEM — follow it where it does not break the rules above:',
          `"""\n${asked}\n"""`
        ]
      : []),
    '',
    ...finalChecks(what, several)
  ].join('\n')
}
