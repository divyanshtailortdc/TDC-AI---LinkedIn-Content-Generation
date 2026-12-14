import { z } from 'zod'
import { MUSIC_MOODS } from '~/lib/video/edit/music'

/**
 * What the model returns for uploaded media: first what it sees, then what
 * the media is for (its message), then one post per platform written from
 * that. Looking and understanding come first in the schema so the posts are
 * written after them, and rest on them: a post written straight from the
 * frames retold a product video caption by caption instead of saying what
 * it means for the reader.
 *
 * No length or count constraints here: the structured-output mode refuses
 * some of them, and the guard enforces the platform's own limits instead.
 */

/** How much a feature carries the media's message (see MediaFeatureSchema). */
export const FEATURE_PRIORITIES = ['lead', 'supporting', 'minor'] as const
export type FeaturePriority = (typeof FEATURE_PRIORITIES)[number]

/**
 * One capability a product or explainer video demonstrates. A post written
 * from the main message alone ("keep customers on your brand") left out what
 * the video showed of it (the mobile preview, the brand settings, the
 * marketing tab), so each is listed, with what it does for the business, and
 * the posts with room are checked for them (./quality).
 *
 * Held to all of them equally, the next posts read like a manual: a bullet
 * per feature, every control named. So each is now ranked (the lead
 * demonstrations carry the post, supporting ones get a clause, minor ones
 * stay out) and grouped by the outcome it serves, and it names the frames
 * it is in, so one no frame shows is dropped (./quality verifiedAnalysis).
 */
export const MediaFeatureSchema = z.object({
  name: z
    .string()
    .describe(
      'The capability in a few plain words, as a reader would name it (mobile preview, brand styling, discount banners). One capability, not one control: brand colours, fonts, logo and button shape are one feature, brand styling, with the controls in "shown". Never a sample name from the demo.'
    ),
  frames: z
    .array(z.number())
    .describe(
      "The numbers of the frames it can be seen in (frame 1 is the first attached; an image is frame 1). Empty only when it comes from the author's notes or what is said in the video alone. A capability that no frame shows and nothing names is not a feature: leave it out."
    ),
  shown: z
    .string()
    .describe(
      'What the media shows of it, in one short sentence: the caption or on-screen text that names it, the controls or settings that make it up, the action and its result.'
    ),
  benefit: z
    .string()
    .describe(
      'Why it matters to the audience, in their business: what it lets them do, or stop worrying about, as a plain outcome that what is shown supports. No figures unless visible or in the notes.'
    ),
  value: z
    .string()
    .describe(
      "What that does for the audience's business, one step further than the benefit: the business result it drives (more repeat sales, fewer status questions to answer, a brand customers trust, less manual work), in a short phrase. Reasoned from what is shown, as a direction, never a measured or promised result; no figures unless visible or in the notes. Empty when nothing follows from it."
    ),
  priority: z
    .enum(FEATURE_PRIORITIES)
    .describe(
      'lead: one of the one to three demonstrations that carry the main message (a title card or caption of its own and the most screen time, or the end result shown). supporting: shown on purpose, but secondary to the lead ones. minor: glimpsed in passing, a single setting, or there only to make another feature work; never a feature a caption or title card names.'
    ),
  group: z
    .string()
    .describe(
      'The outcome for the audience it serves, in two to five plain words (looks like your own store, sells while they wait). Features serving the same outcome share it, written exactly the same way; most media has two to four groups.'
    ),
  terms: z
    .array(z.string())
    .describe(
      'Two to four lower-case words a post naming this feature would use, the plain word first (for a mobile preview: "mobile", "phone"). Single words, no phrases.'
    )
})

/** Where a demonstrated product moves the audience's business. */
export const IMPACT_AREAS = [
  'revenue',
  'customer_experience',
  'efficiency',
  'brand',
  'risk'
] as const
export type ImpactArea = (typeof IMPACT_AREAS)[number]

/**
 * What the demonstrated features add up to for the audience's business. A
 * post that only said what each feature does read like the video's
 * transcript; one that names the business result (repeat sales, customer
 * experience, the team's time) is the marketing post the author wanted.
 * Reasoned from the features, never a measured or promised result.
 */
export const MediaImpactSchema = z.object({
  area: z
    .enum(IMPACT_AREAS)
    .describe(
      'revenue: sales, repeat orders, conversion, order value. customer_experience: what their customers get, trust, fewer frustrations. efficiency: time, manual work, support load, fewer steps. brand: how the business is seen, consistency. risk: mistakes, errors or exposure avoided.'
    ),
  outcome: z
    .string()
    .describe(
      'The business result in one plain sentence, as what the demonstrated features make possible ("every tracking visit becomes a chance to sell again"), never a measured or promised result and no figures unless visible or in the notes.'
    ),
  basis: z
    .string()
    .describe('The demonstrated features it rests on, by name.')
})

/**
 * How posts from a piece of media are written, picked from the content:
 * one fixed shape for every upload read wrong for half of them.
 */
export const POST_STYLES = ['showcase', 'story', 'insight'] as const
export type PostStyle = (typeof POST_STYLES)[number]

/** What the media is for, worked out before any post is written. */
export const MediaMessageSchema = z.object({
  kind: z
    .enum(['product', 'explainer', 'moment', 'announcement', 'other'])
    .describe(
      'product: a product, service or tool shown, demonstrated or promoted (a demo, walkthrough, launch or promo video, a product shot). explainer: a how-to, a tip or an idea explained. moment: an event, a place, people, behind the scenes, a story. announcement: news, hiring, a milestone. other: none of these.'
    ),
  subject: z
    .string()
    .describe(
      'What it is about in a few words: the product, service, idea or occasion, named only as the media or the notes name it. For a product, the capability it shows as a buyer would search for it, with the product\'s name ("AI product recommendations in <product>"), never a screen\'s title or the product\'s wider category.'
    ),
  problem: z
    .string()
    .describe(
      'The problem, frustration or need it addresses, as the media (captions, title cards, what the demo fixes) or the notes put it. Empty when it addresses none.'
    ),
  audience: z
    .string()
    .describe(
      "Who has that problem or would care: a role or a kind of business, from the media, the notes or the author's details. Empty when it cannot be told."
    ),
  industry: z
    .string()
    .describe(
      "The industry or market that audience works in, in the words people search (ecommerce, B2B wholesale, restaurants, SaaS), from the media, the notes or the author's details. Empty when it cannot be told."
    ),
  stakes: z
    .string()
    .describe(
      "Why the problem matters to that audience's business, in one sentence: what it costs them or what they miss while it stays unsolved (a customer sent to a carrier's site is a customer the store stops talking to), reasoned from the media and the notes. Never how common or costly it is in general, and no figures unless visible or in the notes. Empty when it addresses no problem."
    ),
  value: z
    .string()
    .describe(
      'The main message: what changes for that audience, in one sentence. The outcome, not a feature. Empty when it cannot be told.'
    ),
  features: z
    .array(MediaFeatureSchema)
    .describe(
      'Every capability the media demonstrates or names, one per item, in the order it appears, including those on screen only briefly, each checked against the frames it is in. Empty for media that shows no product, service or method.'
    ),
  impact: z
    .array(MediaImpactSchema)
    .describe(
      "What the demonstrated features add up to for the audience's business, one item per area it touches (usually two or three), strongest first. Only what follows from the features listed; empty for media that demonstrates nothing."
    ),
  scaffolding: z
    .array(z.string())
    .describe(
      'Names and data that only make a demo work: a sample company, store or person, test orders, sample addresses, tracking numbers, sample products, prices, discount amounts and codes, placeholder text, and example rules, searches or inputs typed into it ("boots with socks"). Exactly as written in the media. Posts never name or quote these.'
    ),
  postStyle: z
    .enum(POST_STYLES)
    .describe(
      'How the posts are best written for this content, chosen from what it is, not by habit. showcase: it presents a product, service or tool with several capabilities (a launch, promo, demo or walkthrough) and the reader should come away knowing what it is and what it does. story: it shows one moment, result, problem solved, event, place or people, or a product doing one thing: told as a short story of what changes for the reader. insight: someone explains an idea, a tip, an opinion or a how-to (a talk, a lesson, a framework): the post makes its own point on the topic, with takeaways.'
    )
})

/**
 * What is said in a video, from its transcript, in the model's own words:
 * posts copied the speech sentence by sentence when written straight from
 * it, so the speech is understood first and the posts are written from
 * this. Kept with the post, so Regenerate knows it too. All empty when
 * nothing was heard.
 */
export const MediaSpokenSchema = z.object({
  intent: z
    .string()
    .describe(
      'What the speaker wants the viewer to understand, believe or do, in one sentence of your own words. Empty when there is no transcript.'
    ),
  ideas: z
    .array(z.string())
    .describe(
      'The core ideas said in it, most important first, one per item, each a short sentence in your own words (never its sentences); facts, figures and names exactly as said. At most six. Empty when there is no transcript.'
    ),
  takeaways: z
    .array(z.string())
    .describe(
      'What the audience can take away or apply from it, one per item, in your own words; only what follows from what is said. At most four. Empty when there is no transcript.'
    )
})

/** The primary video archetype, used to tailor understanding and storytelling. */
export const VIDEO_ARCHETYPES = [
  'product_demo',
  'educational',
  'talking_head',
  'promotional',
  'visual_story',
  'mixed'
] as const
export type VideoArchetype = (typeof VIDEO_ARCHETYPES)[number]

/** Concrete visual observation across one or more keyframes (scene-level). */
export const VisualSceneSchema = z.object({
  frames: z
    .array(z.number())
    .describe('1-based frame numbers belonging to this visual scene or beat.'),
  setting: z
    .string()
    .describe('Where the scene takes place or what UI/environment is shown.'),
  subjects: z
    .array(z.string())
    .describe('People, products, objects or interface elements visible.'),
  actions: z
    .array(z.string())
    .describe(
      'What happens, changes or is demonstrated visually (vital when dialogue is minimal).'
    ),
  visualText: z
    .array(z.string())
    .describe('On-screen titles, captions, UI labels or OCR text read in these frames.')
})

/** Structured multimodal visual synthesis beyond a one-line summary. */
export const VisualInsightsSchema = z.object({
  videoFormat: z
    .enum(VIDEO_ARCHETYPES)
    .describe(
      'product_demo: software/physical product shown in action. educational: tutorial, tip, framework or explanation. talking_head: speaker addressing camera. promotional: launch, campaign, offer or event promo. visual_story: minimal/no dialogue where visuals carry the narrative. mixed: combines formats.'
    ),
  scenes: z
    .array(VisualSceneSchema)
    .describe('Up to 8 distinct visual scenes or narrative beats in sequence.'),
  visualTakeaways: z
    .array(z.string())
    .describe(
      'What the visuals alone communicate (proof, craft, transformation, emotion, workflow) even without audio.'
    )
})

/** Content-strategist synthesis combining visuals, speech, notes and brand context. */
export const VideoStrategySchema = z.object({
  coreMessage: z
    .string()
    .describe('The single sharpest message this video is communicating.'),
  objective: z
    .string()
    .describe('What the video aims to achieve for the business and viewer.'),
  painPoints: z
    .array(z.string())
    .describe('Audience frustrations or problems this video speaks to.'),
  keyInsights: z
    .array(z.string())
    .describe('Valuable, non-obvious insights derived from the video.'),
  keyBenefits: z
    .array(z.string())
    .describe(
      'Concrete outcomes or benefits supported by what the video demonstrates or says.'
    ),
  recommendedAngles: z
    .array(
      z.object({
        angle: z.string().describe('Distinct storytelling or marketing angle.'),
        targetAudience: z.string().describe('Who this angle resonates with most.'),
        whyItWorks: z
          .string()
          .describe('Why this angle stops the scroll without retelling the video.')
      })
    )
    .describe('2 to 3 strong, original content angles tailored to the brand.')
})

/** Grounded excerpt from the account's own Knowledge Base. */
export const MediaKnowledgeNoteSchema = z.object({
  title: z.string().max(200),
  url: z.string().max(2_000).nullable(),
  excerpt: z.string().max(1_000)
})

export const MediaAnalysisSchema = z.object({
  summary: z
    .string()
    .describe(
      'One or two plain sentences: what the image or video shows, as seen.'
    ),
  details: z
    .array(z.string())
    .describe(
      'Concrete things that can be seen (people and what they do, objects, setting, colours, actions, what changes across the frames), one per item, each a short phrase of a few words; at most ten. Do not quote on-screen text here (it goes in visibleText) or walk through the features (they go in message.features).'
    ),
  visibleText: z
    .array(z.string())
    .describe(
      'Words readable in the media, exactly as written. Empty when there are none.'
    ),
  mood: z.string().describe('The feel of the media in a few words.'),
  uncertain: z
    .array(z.string())
    .describe(
      'What cannot be told from the media alone (who someone is, where or when it is, what is said), so the posts do not claim it.'
    ),
  spoken: MediaSpokenSchema.describe(
    "What is said in the video, from its transcript when one is given, understood before any post is written. Every field empty when there is no transcript."
  ),
  message: MediaMessageSchema.describe(
    'What the media is for, worked out from all of the above, the notes and the author\'s details, before any post is written.'
  ),
  visualInsights: VisualInsightsSchema.optional().describe(
    'Scene-by-scene visual breakdown (objects, actions, demonstrations, on-screen text) for multimodal video understanding.'
  ),
  strategy: VideoStrategySchema.optional().describe(
    'Content strategist synthesis: core message, objective, audience pain points, key insights, key benefits and candidate storytelling angles.'
  )
})

/**
 * A fact found on the web about a video's topic (./research), word for word
 * from the page or search result it came from: outside evidence a post may
 * add to the video's message, credited to its source.
 */
export const MediaResearchNoteSchema = z.object({
  source: z.string().max(200),
  url: z.string().max(2_000),
  quote: z.string().max(1_000)
})

/**
 * A hashtag seen on recent posts about a video's topic (./research), and in
 * how many of the search results it was: what people tag the topic with now.
 */
export const MediaHashtagInUseSchema = z.object({
  tag: z.string().max(60),
  uses: z.number().int().min(1)
})

/**
 * The analysis as kept with a post: what the model said about the media,
 * what was heard in its transcript, and the research/knowledge found for it,
 * so checks, the fix pass and Regenerate may use the same evidence.
 */
export const StoredMediaAnalysisSchema = MediaAnalysisSchema.extend({
  transcript: z.string().optional(),
  research: z.array(MediaResearchNoteSchema).max(10).optional(),
  hashtagsInUse: z.array(MediaHashtagInUseSchema).max(20).optional(),
  knowledge: z.array(MediaKnowledgeNoteSchema).max(6).optional(),
  /**
   * Its posts were written from the video as a reference (its topic and
   * message, a fresh take) rather than about what it demonstrates: Regenerate
   * and the checks hold them to that, not to covering every feature.
   */
  fromReference: z.boolean().optional()
})

/**
 * The analysis when the model writes it beside something else in one answer.
 * The scene breakdown and the strategist's read come from a call of their
 * own (VideoScenesStrategySchema): with them, every schema the analysis is
 * in was rejected by the API, "The compiled grammar is too large" (tried
 * against Sonnet 5.5 on 2026-12-14). Adding fields here or to the posts can
 * bring that back: send the schema once before shipping.
 */
const AnalysisCoreSchema = MediaAnalysisSchema.omit({
  visualInsights: true,
  strategy: true
})

/**
 * A video looked at and understood, before research and before any post.
 * Asked for beside VideoScenesStrategySchema, on the same frames, and
 * merged with it (./index).
 */
export const MediaUnderstandingSchema = z.object({
  analysis: AnalysisCoreSchema,
  searchTopics: z
    .array(z.string())
    .describe(
      "2 to 3 short search phrases (2 to 4 words each) for the video's wider topic and the audience's field, as people search and tag them (\"ecommerce customer experience\", \"order tracking\"): never a product, brand or person's name from the video."
    )
})

export const MediaPostItemSchema = z.object({
  platform: z
    .string()
    .describe('The platform id, exactly as listed in the request.'),
  angle: z
    .string()
    .describe(
      "Written before the post, never posted: the plan. This post's main message in a sentence (the reader's business problem, opportunity, or what changes for them), from its own perspective rather than the media's opening, wording or order, then the sections or groups it covers, strongest first, each with the outcome it names and the features that make it happen, then the business impact it closes on and the next step its call to action asks for."
    ),
  keyBenefits: z
    .array(z.string())
    .optional()
    .describe(
      '2 to 4 concrete audience benefits highlighted in this platform post, grounded in the video.'
    ),
  hook: z.string().describe('The opening line(s) that stop the scroll.'),
  body: z
    .string()
    .describe(
      'The rest of the caption, after the hook and before the call to action, ending on the conclusion. May be empty.'
    ),
  cta: z
    .string()
    .describe(
      'The call to action that closes the post: one next step that follows from it, as the platform and the call-to-action rules say.'
    ),
  hashtags: z
    .array(z.string())
    .describe(
      'One hashtag per item, without the # sign and without spaces (ProductRecommendations, Ecommerce), never several in one item, most important first: what the post is about, the product\'s name, then the industry or the result it serves.'
    ),
  firstComment: z
    .string()
    .describe(
      "The platform's comment field as described for it; empty when it needs none."
    ),
  title: z
    .string()
    .describe('The video title, for YouTube only; empty everywhere else.'),
  altText: z
    .string()
    .describe(
      'For an image: a plain description for screen readers. Empty for a video.'
    )
})

/**
 * The second half of a video's understanding, asked for at the same time as
 * MediaUnderstandingSchema: in one schema the two were too large to compile.
 */
export const VideoScenesStrategySchema = z.object({
  visualInsights: VisualInsightsSchema,
  strategy: VideoStrategySchema
})

/**
 * An image's, a set's or a short video's analysis and posts in one answer.
 * buildPrompt never asks for the scene breakdown, the strategy or a post's
 * keyBenefits, so they are left out: with them the schema was too large to
 * compile, and a short video's still was with keyBenefits alone.
 */
export const MediaPostSchema = z.object({
  analysis: AnalysisCoreSchema,
  posts: z.array(MediaPostItemSchema.omit({ keyBenefits: true }))
})

/**
 * A short video edited from the media (Create from media → Short video):
 * which of the frames shown its moments are built around, in the order it
 * plays them, with the few words on screen for each, and the music's mood.
 * Asked for in the same call as the posts, so it costs a few hundred output
 * tokens and no call of its own; src/lib/video/edit/moments.ts turns it
 * into the first edit, which the user changes as they like.
 */
export const ReelSchema = z.object({
  moments: z
    .array(
      z.object({
        frame: z
          .number()
          .describe(
            'The number of the frame this moment is built around (frame 1 is the first attached).'
          ),
        caption: z
          .string()
          .describe(
            'The words on screen during it: 2 to 7 plain words that move the story on (the hook first, then what changes for the viewer). Never a URL, a hashtag, or demo sample data.'
          ),
        seconds: z
          .number()
          .describe(
            'How long it stays on screen: 1.5 to 5 seconds; long enough to read its words.'
          ),
        focusX: z
          .number()
          .describe(
            'Where across the frame the part this moment is about sits, from 0 (left edge) to 1 (right edge); 0.5 is the middle. A wide frame is cropped to about its middle two thirds around this point in a vertical video, so point at the words, button or panel that matters.'
          )
      })
    )
    .describe(
      'The short video, moment by moment, in the order it plays (not necessarily the order of the frames): 3 to 8 moments, the first a hook that earns the next second, the last a payoff or the end result. Pick frames that show the point clearly; skip near-duplicates, blurry frames and frames of only text the caption already says.'
    ),
  music: z
    .enum(MUSIC_MOODS)
    .describe('The mood of background music that suits it.'),
  ownWords: z
    .boolean()
    .describe(
      'True when the clips show words of their own drawn into the picture: subtitles, headlines or titles (not words on a screen being demonstrated).'
    )
})

/** The posts and, for a short video, its moments. */
export const MediaReelPostSchema = MediaPostSchema.extend({ reel: ReelSchema })

export type VisualScene = z.infer<typeof VisualSceneSchema>
export type VisualInsights = z.infer<typeof VisualInsightsSchema>
export type VideoStrategy = z.infer<typeof VideoStrategySchema>
export type MediaKnowledgeNote = z.infer<typeof MediaKnowledgeNoteSchema>
export type Reel = z.infer<typeof ReelSchema>
export type MediaFeature = z.infer<typeof MediaFeatureSchema>
export type MediaImpact = z.infer<typeof MediaImpactSchema>
export type MediaMessage = z.infer<typeof MediaMessageSchema>
export type MediaSpoken = z.infer<typeof MediaSpokenSchema>
export type MediaResearchNote = z.infer<typeof MediaResearchNoteSchema>
export type MediaHashtagInUse = z.infer<typeof MediaHashtagInUseSchema>
export type MediaAnalysis = z.infer<typeof StoredMediaAnalysisSchema>
export type MediaPostItem = z.infer<typeof MediaPostItemSchema>
export type MediaPostOutput = z.infer<typeof MediaPostSchema>

/**
 * A request to rewrite posts that failed their checks: over their
 * platform's limit, or written in a way the checks catch (see ./quality).
 */
export const FixSchema = z.object({
  posts: z.array(MediaPostItemSchema)
})
