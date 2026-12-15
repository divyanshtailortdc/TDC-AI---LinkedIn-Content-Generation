import assert from 'node:assert'
import { describe, it } from 'node:test'
import { featureGroups, groupsToCover } from '../src/lib/ai/skills/media-post/features'
import {
  generalisationsIn,
  hashtagsInText,
  hashtagsNameSubject,
  mediaLinksOf,
  mediaPostProblems,
  missingFeatures,
  quotedScreenText,
  sampleNamesOf,
  twoAsksIn,
  verifiedAnalysis
} from '../src/lib/ai/skills/media-post/quality'
import {
  buildInstructions,
  buildWritePrompt,
  renderPlatformBlock
} from '../src/lib/ai/skills/media-post/prompt'
import { hashtagsInResults } from '../src/lib/ai/skills/media-post/hashtags-in-use'
import type {
  MediaAnalysis,
  MediaFeature
} from '../src/lib/ai/skills/media-post/schema'
import type { MediaPostDraft } from '../src/lib/media-upload/drafts'
import {
  countListLines,
  countSequenceOpenings,
  findFeatureSheetPhrases,
  findInterfaceNarration,
  findLongLists,
  findMediaNarration,
  findPromisedResults,
  findPromotionalPhrases,
  findRepeatedWording,
  findRestatedSentences,
  findRetoldCaptions,
  findUnsupportedCapabilities,
  headingsOf,
  itemTextOf,
  listRunsOf,
  withoutHeadings
} from '../src/lib/lint/writing-checks'
import { goldenCases } from './fixtures/generation'

/**
 * A 65-second launch video for a tracking page builder, as the model
 * described it: caption cards over a demo in a sample store.
 */
const analysis: MediaAnalysis = {
  summary:
    'A product walkthrough of Track360, a branded order tracking page builder, shown in a sample workspace for a store called Northwind Outfitters.',
  details: [
    'Caption cards over screens of a tracking page editor',
    'A tracking page showing an In transit parcel from Austin to Denver',
    'A banner: Thanks for your order: 15% off your next one'
  ],
  visibleText: [
    'Carrier sites send customers away.',
    'Your page keeps them.',
    'Set your brand once, see it live.',
    'Banners, offers and links, shown to every visitor.',
    'Customers get answers without leaving your brand.',
    'Offers right where they are already looking.',
    'Thanks for your order: 15% off your next one',
    'Keep customers on your brand'
  ],
  mood: 'Clean, calm product demo',
  uncertain: ['What the voice-over says'],
  spoken: { intent: '', ideas: [], takeaways: [] },
  message: {
    kind: 'product',
    subject: 'Track360 tracking pages',
    problem:
      'Carrier tracking sites send customers away from the store after the sale.',
    audience: 'Online store owners and ecommerce teams',
    industry: 'ecommerce',
    stakes:
      'A buyer sent to a carrier site is a buyer the store stops talking to, just when they are paying attention.',
    value:
      'Customers check their order on a page that looks like the store, next to its offers.',
    features: [
      {
        name: 'Brand styling',
        frames: [5],
        shown: 'Caption "Set your brand once, see it live." over logo, brand colour, font and rounding controls',
        benefit: 'The tracking page looks like the rest of the store',
        value: 'A brand buyers recognise after the sale',
        priority: 'lead',
        group: 'Looks like your own store',
        terms: ['brand', 'logo', 'colours']
      },
      {
        name: 'Mobile preview',
        frames: [6],
        shown: 'Caption "Check it on mobile before you publish." over a phone-width page',
        benefit: 'Check the page on a phone before it goes live',
        value: 'No customer meets a broken page',
        priority: 'supporting',
        group: 'Looks like your own store',
        terms: ['mobile']
      },
      {
        name: 'Banners and offers',
        frames: [7, 8],
        shown: 'Caption "Banners, offers and links, shown to every visitor." over a Marketing tab with a fall banner, a repeat-order discount and bestsellers',
        benefit: 'Sell again to buyers while they check their order',
        value: 'More repeat orders',
        priority: 'lead',
        group: 'Sells while they wait',
        terms: ['banner', 'offer', 'discount']
      },
      {
        name: 'Preview link',
        frames: [10],
        shown: 'Caption "A preview link, to check edits before you publish."',
        benefit: 'Check saved edits before customers see them',
        value: 'Fewer mistakes in front of customers',
        priority: 'supporting',
        group: 'Nothing goes live unchecked',
        terms: ['preview']
      },
      {
        name: 'Light and dark designs',
        frames: [4],
        shown: 'A Light design / Dark design switch in the editor',
        benefit: 'Match the store whichever look it uses',
        value: '',
        priority: 'minor',
        group: 'Looks like your own store',
        terms: ['dark']
      }
    ],
    impact: [
      {
        area: 'revenue',
        outcome: 'Every tracking visit becomes a chance to sell again.',
        basis: 'Banners and offers'
      },
      {
        area: 'brand',
        outcome: 'The store stays in front of the buyer after the sale.',
        basis: 'Brand styling, Mobile preview'
      }
    ],
    scaffolding: ['Northwind Outfitters', 'Austin to Denver', '794644790001'],
    postStyle: 'showcase'
  }
}

const draft = (overrides: Partial<MediaPostDraft> = {}): MediaPostDraft => ({
  platform: 'linkedin',
  formatId: 'linkedin.post',
  hook: '',
  body: '',
  cta: '',
  hashtags: [],
  firstComment: '',
  title: '',
  altText: '',
  ...overrides
})

/**
 * The marketing post the author asked for (2026-12-11): a business hook,
 * the capability and why it matters, what the video demonstrates grouped
 * under headings that name outcomes, each line a feature and its value,
 * the business impact, a conclusion, and a call to action.
 */
const goodPost = draft({
  hook: "Your customers ask where their order is, and the carrier link sends them to someone else's site.",
  body: [
    'A tracking page on your own address keeps that moment with you, and turns a status check into time with your brand.',
    [
      'Looks like your own store',
      '• Your logo and colours go on it once, so buyers never feel they have left you.',
      '• A mobile preview shows how it reads on a phone before any customer opens it.'
    ].join('\n'),
    [
      'Sells while they wait',
      '• A banner or a discount for the next order sits under the parcel status, where buyers are already looking.'
    ].join('\n'),
    [
      'Nothing goes live unchecked',
      '• A preview link shows saved edits to your team before customers see them.'
    ].join('\n'),
    'Together that protects the brand after the sale and gives repeat orders a natural place to start.',
    'Delivery news is part of your store now.'
  ].join('\n\n'),
  cta: 'Where do your customers land today when they track a parcel?',
  hashtags: ['OrderTracking', 'Ecommerce', 'CustomerRetention']
})

/** The same post told as a short story, the shape the engine used to ask for. */
const storyPost = draft({
  ...goodPost,
  body: [
    'A tracking page on your own address keeps that moment with you, and it can do more than report a status.',
    'Set your logo and colours once, and the page looks like the rest of your store. A mobile preview shows you how it reads on a phone before anyone opens it.',
    'Then it starts to sell. A banner or a discount for the next order sits right under the parcel status, where buyers are already looking.',
    'Edits stay private until you are happy with them: a preview link shows the saved version to your team before any customer sees it.'
  ].join('\n\n')
})

describe('checking a post written from a video', () => {
  const { ctx } = goldenCases()[0]!
  const check = { ctx, kind: 'video' as const, analysis, notes: '' }

  it('passes a marketing post: business hook, outcomes under headings, impact, call to action', () => {
    assert.deepStrictEqual(mediaPostProblems(goodPost, check), [])
    // A statement is a call to action too.
    assert.deepStrictEqual(
      mediaPostProblems(
        draft({ ...goodPost, cta: 'See how your own tracking page could look: the link is in the first comment.' }),
        check
      ),
      []
    )
  })

  it("sends back a LinkedIn product post told in running paragraphs, not a moment's", () => {
    const problems = mediaPostProblems(storyPost, check)
    assert.ok(
      problems.some(p => /^It tells what the video demonstrates in running paragraphs\. Lay it out/.test(p)),
      problems.join('\n')
    )
    const moment = mediaPostProblems(storyPost, {
      ...check,
      analysis: { ...analysis, message: { ...analysis.message, kind: 'moment' as const } }
    })
    assert.ok(!moment.some(p => /running paragraphs/.test(p)), moment.join('\n'))
  })

  it('sends back a LinkedIn post with no call to action', () => {
    const problems = mediaPostProblems(draft({ ...goodPost, cta: '' }), check)
    assert.ok(problems.some(p => /^It has no call to action\./.test(p)), problems.join('\n'))
  })

  it("sends back the author's goal when the video is about something else", () => {
    const goalCtx = {
      ...ctx,
      primaryGoal: {
        ...ctx.primaryGoal!,
        title: 'Get found by AI shoppers',
        keyMessage: 'Buyers now ask AI assistants where to buy.',
        ctas: [
          {
            action: 'Visit the site to see how TDC Signal tracks AI visibility',
            url: null
          }
        ]
      }
    }
    const leaky = draft({
      ...goodPost,
      cta: 'Visit the site to see how TDC Signal tracks AI visibility, and ask yourself: whose page do they see?'
    })
    const problems = mediaPostProblems(leaky, { ...check, ctx: goalCtx })
    const found = problems.find(p => /from the author's current goal, which this video is not about/.test(p))
    assert.ok(found, problems.join('\n'))
    assert.match(found, /^It brings in "AI", "TDC", "Signal"/)
    // The same goal, with a video about it: its names are the video's.
    const about = mediaPostProblems(leaky, {
      ...check,
      ctx: goalCtx,
      analysis: { ...analysis, transcript: 'TDC Signal shows where AI assistants mention your store.' }
    })
    assert.ok(!about.some(p => /current goal/.test(p)), about.join('\n'))
    // A goal's ordinary words, and a post that leaves the goal out, pass.
    assert.deepStrictEqual(mediaPostProblems(goodPost, { ...check, ctx: goalCtx }), [])
    // A goal the author picked for this video is what the post serves.
    const picked = mediaPostProblems(leaky, { ...check, ctx: { ...goalCtx, goalChosen: true } })
    assert.ok(!picked.some(p => /current goal/.test(p)), picked.join('\n'))
  })

  it('serves the goal the author picked, with its link where the platform takes it', () => {
    const goal = {
      ...ctx.primaryGoal!,
      title: 'Win tracking page customers',
      ctas: [{ action: 'Book a demo', url: 'https://northwind.example/demo' }],
      linkStrategy: 'first_comment' as const
    }
    const picked = { ...ctx, primaryGoal: goal, selectedGoals: [goal], goalChosen: true }

    const instructions = buildInstructions(picked)
    assert.ok(instructions.includes('THE GOAL THE AUTHOR PICKED FOR THESE POSTS'))
    assert.ok(instructions.includes('Title: Win tracking page customers'))
    assert.ok(instructions.includes('The author picked a goal for these posts, and it asks readers to: Book a demo (link: https://northwind.example/demo).'))
    assert.ok(!instructions.includes("THE AUTHOR'S CURRENT GOAL"))
    assert.ok(!instructions.includes('and no goal is about something else it shows'))

    // Its link: the first comment on LinkedIn, the post on request, the bio on Instagram.
    const linkedin = renderPlatformBlock(picked, 'linkedin', 'linkedin.post', 'video')
    assert.match(linkedin, /First comment: when the call to action is one of the goal's asks with a link, that link/)
    const inPost = renderPlatformBlock(
      { ...picked, primaryGoal: { ...goal, linkStrategy: 'body' as const } },
      'linkedin',
      'linkedin.post',
      'video'
    )
    assert.match(inPost, /put that link in the post once, beside the call to action\. First comment: leave empty\./)
    const instagram = renderPlatformBlock(picked, 'instagram', 'instagram.caption', 'video')
    assert.match(instagram, /Never write a URL: links do not work here\. When the call to action is one of the goal's asks with a link, say the link is in the bio\./)

    // "No specific goal": about the media alone.
    const none = buildInstructions({ ...ctx, primaryGoal: null, selectedGoals: [], goalChosen: true })
    assert.ok(none.includes('The author picked no goal for these posts'))
    assert.ok(none.includes('and no goal is about something else') === false)
    assert.ok(none.includes('the call to action is one direct step to see it'))

    // Not picked (a post saved before goals could be): as before.
    const before = buildInstructions(ctx)
    assert.ok(before.includes("THE AUTHOR'S CURRENT GOAL (steer toward it only where this media is about the same thing"))
    assert.ok(before.includes('and no goal is about something else it shows'))
    assert.ok(!renderPlatformBlock(ctx, 'linkedin', 'linkedin.post', 'video').includes("the goal's asks"))
  })

  it('sends back a description of the screen, for a product only', () => {
    const screen = draft({
      ...goodPost,
      body: `${goodPost.body}\n\nOpen the Marketing tab, click Save, and use the Desktop and Mobile toggle in the editor.`
    })
    const problems = mediaPostProblems(screen, check)
    const found = problems.find(p => /describe the screen, not the reader's business/.test(p))
    assert.ok(found, problems.join('\n'))
    assert.match(found, /^"click", "toggle", "the marketing tab"/)
    const moment = mediaPostProblems(screen, {
      ...check,
      analysis: { ...analysis, message: { ...analysis.message, kind: 'moment' as const } }
    })
    assert.ok(!moment.some(p => /describes? the screen/.test(p)), moment.join('\n'))
  })

  it('sends back results the video cannot show, unless the author promises them', () => {
    const promise = draft({
      ...goodPost,
      body: `${goodPost.body}\n\nIt will double your repeat sales and cut support tickets by half, guaranteed.`
    })
    const problems = mediaPostProblems(promise, check)
    const found = problems.find(p => /promises a result the video cannot show/.test(p))
    assert.ok(found, problems.join('\n'))
    for (const phrase of ['guaranteed', 'will double', 'cut support tickets by half']) {
      assert.ok(found.includes(phrase), `${phrase} in ${found}`)
    }
    const theirs = mediaPostProblems(promise, {
      ...check,
      notes: 'Our promise: it will double your repeat sales and cut support tickets by half, guaranteed.'
    })
    assert.ok(!theirs.some(p => /promises a result/.test(p)), theirs.join('\n'))
  })

  it('sends back a crowded section and bullets that only name a feature', () => {
    const crowded = draft({
      ...goodPost,
      body: [
        'A tracking page on your own address keeps that moment with you.',
        [
          'Looks like your own store',
          '• Logo',
          '• Brand colours',
          '• A mobile preview shows how it reads on a phone before anyone opens it.',
          '• Light and dark designs match whichever look your store uses.',
          '• Your own fonts carry the same voice from checkout to the doorstep.',
          '• Button shapes and rounding follow your store, so nothing looks borrowed.'
        ].join('\n'),
        'Delivery news is part of your store now, and a banner or discount sits under it.'
      ].join('\n\n')
    })
    const problems = mediaPostProblems(crowded, check)
    const has = (pattern: RegExp) =>
      assert.ok(problems.some(p => pattern.test(p)), `${pattern}\n${problems.join('\n')}`)
    has(/^"Looks like your own store" has 6 lines under it\. Keep a section to 5 at most/)
    has(/^"• Logo", "• Brand colours" name a feature without what it does\./)
  })

  it("holds the post to the voice-over as evidence, never as a script", () => {
    const transcript =
      'Your customers want to know where their order is. With Track360 they get notifications by email at every step, on a page that carries your brand from the first scan to the doorstep.'
    const heard = { ...check, analysis: { ...analysis, transcript } }
    // A capability only the voice-over names is in the media.
    const notified = draft({
      ...goodPost,
      body: goodPost.body.replace(
        'Delivery news is part of your store now.',
        'Email notifications keep buyers posted, and delivery news is part of your store now.'
      )
    })
    assert.ok(
      mediaPostProblems(notified, check).some(p => /"notifications"/.test(p)),
      'without the voice-over, notifications are a guess'
    )
    assert.deepStrictEqual(mediaPostProblems(notified, heard), [])
    // Read out word for word, it is the transcript.
    const readOut = draft({
      ...goodPost,
      body: `${goodPost.body}\n\nThey get notifications by email at every step, on a page that carries your brand from the first scan to the doorstep.`
    })
    assert.ok(
      mediaPostProblems(readOut, heard).some(p => /is the video's voice-over read out word for word/.test(p))
    )
  })

  it("sends back a post that reads the video's speech back, not one that uses its ideas", () => {
    const transcript =
      'Every week our support team answers the same question from buyers who want to know where their parcel is right now. ' +
      'So we built a tracking page that lives on your own store address, and it cut those tickets by 40% in the first month.'
    const spoken = { ...check, transcript }
    // Its own take, and the figure as said: passes.
    const own = draft({
      ...goodPost,
      body: `${goodPost.body}\n\nOne store saw 40% fewer "where is my order" tickets in a month.`
    })
    assert.deepStrictEqual(mediaPostProblems(own, spoken), [])
    // The video's opening line as the hook.
    const hook = mediaPostProblems(
      draft({ ...goodPost, hook: 'Every week our support team answers the same question from buyers.' }),
      spoken
    )
    assert.ok(hook.some(p => /The hook .* is the video's own words/.test(p)), hook.join('\n'))
    // A sentence of it in the body.
    const body = mediaPostProblems(
      draft({
        ...goodPost,
        body: `${goodPost.body}\n\nWe built a tracking page that lives on your own store address.`
      }),
      spoken
    )
    assert.ok(body.some(p => /is what is said in the video, word for word/.test(p)), body.join('\n'))
    // Without the transcript, the 40% would be an invented figure.
    assert.ok(mediaPostProblems(own, check).length > 0)
  })

  it('keeps a figure that research found, credited, and gives the writer no transcript', () => {
    const transcript =
      'Every week our support team answers the same question from buyers who want to know where their parcel is right now.'
    const researched: MediaAnalysis = {
      ...analysis,
      research: [
        {
          source: 'Parcel Monitor',
          url: 'https://example.com/report',
          quote: '62% of online shoppers check their delivery status at least once a day.'
        }
      ]
    }
    const post = draft({
      ...goodPost,
      body: `${goodPost.body}\n\nParcel Monitor found 62% of online shoppers check delivery status daily.`
    })
    assert.deepStrictEqual(mediaPostProblems(post, { ...check, analysis: researched }), [])
    assert.ok(mediaPostProblems(post, check).length > 0, 'without research the figure is invented')

    // An insight post makes its own point on the video's topic.
    const explained: MediaAnalysis = {
      ...researched,
      message: { ...researched.message, postStyle: 'insight' }
    }
    const prompt = buildWritePrompt(ctx, {
      analysis: explained,
      targets: [{ platform: 'linkedin', formatId: 'linkedin.post' }],
      notes: ''
    })
    assert.ok(!prompt.includes(transcript) && !prompt.includes('<transcript>'))
    assert.ok(prompt.includes('Parcel Monitor: "62% of online shoppers'))
    assert.ok(prompt.includes('someone who watched the video and then reads the post feels both are about the same topic'))
    assert.ok(prompt.includes('Shape: the fresh hook'))
    assert.ok(!prompt.includes('every lead and supporting feature'))
    assert.ok(!prompt.includes('one short paragraph per group of what the media demonstrates'))
  })

  it('counts the hashtags recent posts use, and sends back one made up for the post', () => {
    const inUse = hashtagsInResults([
      { title: 'Where is my order? #Ecommerce', snippet: 'Buyers want answers. #CustomerExperience #ecommerce #Logistics' },
      { title: 'Post-purchase matters', snippet: '#Ecommerce #CustomerExperience #viral #2025' },
      { title: 'Shipping', snippet: 'Tracking pages #Ecommerce #Logistics #ShopifyTips' },
      { title: 'Retention', snippet: '#CustomerExperience #Retention #Logistics' },
      { title: 'D2C', snippet: '#Retention #ShopifyTips #DTC #DTC' },
      { title: 'More', snippet: 'email#notatag #DTC' }
    ])
    assert.deepStrictEqual(inUse.slice(0, 3), [
      { tag: 'CustomerExperience', uses: 3 },
      { tag: 'Ecommerce', uses: 3 },
      { tag: 'Logistics', uses: 3 }
    ])
    assert.ok(!inUse.some(h => /viral|2025|notatag/i.test(h.tag)))

    const madeUp = mediaPostProblems(
      draft({ ...goodPost, hashtags: ['Ecommerce', 'BrandedOrderTrackingPages'] }),
      check
    )
    assert.ok(madeUp.some(p => /#BrandedOrderTrackingPages" is a hashtag nobody follows/.test(p)), madeUp.join('\n'))
    const listed = mediaPostProblems(
      draft({ ...goodPost, hashtags: ['Ecommerce', 'BrandedOrderTrackingPages'] }),
      { ...check, analysis: { ...analysis, hashtagsInUse: [{ tag: 'BrandedOrderTrackingPages', uses: 4 }] } }
    )
    assert.ok(!listed.some(p => /nobody follows/.test(p)), listed.join('\n'))
  })

  it("sends back a hook that is the video's own caption", () => {
    const problems = mediaPostProblems(
      draft({ ...goodPost, hook: 'Customers get answers without leaving your brand.' }),
      check
    )
    assert.ok(
      problems.some(p => /The hook .* is the video's own caption/.test(p)),
      problems.join('\n')
    )
  })

  it('sends back a post that narrates the video and drops what it demonstrates', () => {
    // Written from this video after the first rework (two or three features
    // at most, "point to the moment worth watching"): no mobile preview.
    const abstract = draft({
      hook: 'Once an order ships, the buyer asks one question: where is it? A carrier site often answers it, and your brand is gone.',
      body: [
        "This video shows a different route. The tracking page carries the store's own logo, name, phone line and heading, so the answer arrives inside the brand.",
        'The moment worth watching is the view a shopper sees. A tracking number goes in, the status comes back, and a discount code and a product row sit right below it.',
        'There is also a preview link that shows saved edits before anything goes live.'
      ].join('\n\n'),
      cta: 'When a shopper asks where their order is, whose page do they land on?',
      hashtags: ['OrderTracking', 'CustomerExperience', 'eCommerce']
    })
    const problems = mediaPostProblems(abstract, check)
    const narration = problems.find(p => /narrates the video/.test(p))
    assert.ok(narration, problems.join('\n'))
    assert.match(narration, /"this video shows"/)
    assert.match(narration, /"moment worth watching"/)
    // A supporting feature is kept, in a clause.
    const missing = problems.find(p => /leaves out what the video demonstrates/.test(p))
    assert.ok(missing, problems.join('\n'))
    assert.match(missing, /Mobile preview, for "Looks like your own store" \(Check the page on a phone before it goes live\)/)
    // Covered, or minor: not asked for.
    assert.doesNotMatch(missing, /Brand styling|Banners and offers|Preview link|Light and dark/)

    // Without the offers, a lead demonstration is missing too.
    const noOffers = draft({
      ...abstract,
      body: abstract.body.replace(/, and a discount code and a product row sit right below it/, '')
    })
    const both = mediaPostProblems(noOffers, check).find(p =>
      /leaves out what the video demonstrates/.test(p)
    )
    assert.match(both!, /Mobile preview, .*; Banners and offers, a lead demonstration \(Sell again to buyers while they check their order\)/)
  })

  it('sends back a post too short to say what the features do', () => {
    const terse = draft({
      hook: 'Carrier links send your buyers away.',
      body: 'Brand it, preview it on mobile, add a banner.',
      cta: 'Where do your buyers land?',
      hashtags: ['OrderTracking']
    })
    const problems = mediaPostProblems(terse, check)
    assert.ok(
      problems.some(p => /^At \d+ characters it is too short for what the video demonstrates\. .*\(610 characters or more/.test(p)),
      problems.join('\n')
    )
  })

  it('holds only platforms with room to every feature, and only for what demonstrates something', () => {
    const tweet = draft({
      platform: 'x',
      formatId: 'x.post',
      hook: 'Carrier links send your buyers away. A tracking page in your own colours keeps them on your store.',
      body: '',
      cta: 'Where do yours land?'
    })
    const xProblems = mediaPostProblems(tweet, check)
    assert.ok(!xProblems.some(p => /leaves out|too short/.test(p)), xProblems.join('\n'))

    const moment = {
      ...check,
      analysis: { ...analysis, message: { ...analysis.message, kind: 'moment' as const } }
    }
    const short = draft({ ...goodPost, body: 'A tracking page on your own address.' })
    const momentProblems = mediaPostProblems(short, moment)
    assert.ok(!momentProblems.some(p => /leaves out|too short/.test(p)), momentProblems.join('\n'))
  })

  it('sends back hashtags written into the text, unless the author writes them there', () => {
    const tagged = draft({
      ...goodPost,
      body: `${goodPost.body}\n\nBuilt for #ecommerce teams who care about #CX.`
    })
    const problems = mediaPostProblems(tagged, check)
    assert.ok(
      problems.some(p => /"#ecommerce", "#CX" are written into the text\. Hashtags go only in the hashtags field/.test(p)),
      problems.join('\n')
    )
    const theirs = mediaPostProblems(tagged, {
      ...check,
      notes: 'We always say #ecommerce and #CX in our posts.'
    })
    assert.ok(!theirs.some(p => /written into the text/.test(p)), theirs.join('\n'))
  })

  it('sends back the walkthrough the engine used to write', () => {
    // The post written from this video before the rework, as published.
    const walkthrough = draft({
      hook: 'A customer asks where their order is. Your answer is a carrier link that sends them off your brand.',
      body: [
        'That is the gap this walkthrough shows. It is a sample workspace for a fictional store, Northwind Outfitters, building a tracking page in five steps.',
        "First, set the brand once: name, logo, phone line and a heading like 'Track your Northwind order'.",
        'Then add offers. The Marketing tab holds a fall banner, a repeat-order discount, a bestsellers grid and a delivery promise. Each one switches on or off.',
        "Then share one link. Preview the saved edits first, since customers can't see the preview. The sample shows an 'In transit' parcel from Austin to Denver and a 15% off code under the tracking steps.",
        'Where do your customers go today when they ask where their order is?'
      ].join('\n\n'),
      hashtags: ['OrderTracking', 'eCommerce', 'CustomerExperience']
    })
    const problems = mediaPostProblems(walkthrough, check)
    assert.ok(problems.some(p => /walks through the video step by step/.test(p)))
    assert.ok(
      problems.some(p => /"this walkthrough shows" narrates the video/.test(p)),
      problems.join('\n')
    )
    // Every control in a row, as the manual has them.
    assert.ok(
      problems.some(p => /^"First, set the brand once: name, logo, phone line and a heading .*" names 4 things in one sentence, as a manual would\./.test(p)),
      problems.join('\n')
    )
    assert.ok(
      problems.some(p =>
        /sample data \("Northwind Outfitters", "Austin to Denver"\)/.test(p)
      )
    )
    assert.ok(problems.some(p => /has no call to action/.test(p)))
    // The 15% is on screen: not an invented figure.
    assert.ok(!problems.some(p => /15%/.test(p)), problems.join('\n'))
  })

  it('sends back the feature sheet the engine wrote next', () => {
    // Written from this video on 2026-11-26, once every feature was
    // required: a list announced, a bullet per feature, every control in a
    // row, and the main message said again at the end.
    const sheet = draft({
      hook: "A customer buys from you, then clicks through to a carrier's site to ask where the order is.",
      body: [
        'That is where they leave your brand. A tracking page on your own address keeps them with you.',
        'Track360 builds that page. Here is what it does for you:',
        [
          "• Your logo, colours, font and button shape go on the page, so it looks like your store and not a carrier's. A light and dark option lets visitors pick the one they prefer.",
          '• A mobile preview lets you see how the page reads on a phone before you publish it.',
          '• Banners, a promo code, a product grid, a delivery promise and social links sit on the page, so customers see an offer while they are already checking an order.',
          '• One tracking link goes into your emails and onto your website, so nobody is pointed to a carrier page.',
          '• A separate preview link shows your saved edits with sample data, so you check changes before customers see anything.'
        ].join('\n'),
        'Customers still get their status and event history, and a button to track another order. They just get it without leaving your brand.'
      ].join('\n\n'),
      cta: "When a customer asks about their delivery today, do they land on your brand or on someone else's page?",
      hashtags: ['OrderTracking', 'Ecommerce', 'CustomerExperience']
    })
    const problems = mediaPostProblems(sheet, check)
    const has = (pattern: RegExp) =>
      assert.ok(problems.some(p => pattern.test(p)), `${pattern}\n${problems.join('\n')}`)
    has(/^It is a list of 5 points, one under another, with nothing leading into it, which reads like a feature sheet\./)
    has(/^"Your logo, colours, font and button shape go on the page, .*" names 4 things in one sentence/)
    has(/^"here is what it does" announces a feature list\./)
    has(/^"They just get it without leaving your brand\." says again what "That is where they leave your brand\." already said\./)
    // What it covers is not the problem.
    assert.ok(!problems.some(p => /leaves out|too short/.test(p)), problems.join('\n'))
  })

  it('passes a product showcase: hook, the product, a feature line per group, an invitation', () => {
    const showcaseCheck = {
      ...check,
      analysis: {
        ...analysis,
        message: { ...analysis.message, postStyle: 'showcase' as const }
      }
    }
    const showcase = draft({
      hook: "The customer experience doesn't end at checkout. That's where it starts.",
      body: [
        'What happens after the order decides whether a buyer comes back.',
        'Meet Track360, a tracking page that keeps shoppers with your store after they buy.',
        'Everything they see after checkout, in one place:',
        [
          '🎨 Branded Tracking Pages: customers follow their parcel on a page with your logo and colours.',
          '📱 Mobile Preview: check how the page reads on a phone before it goes live.',
          '🛍️ Offers While They Wait: a banner or a discount for the next order sits beside the parcel status.',
          '🔗 Private Preview Link: your team checks saved edits before they go public.'
        ].join('\n\n'),
        'Because the moment a buyer checks their parcel is a moment they are already looking at you.',
        'Track every order. Answer before they ask. Win the next sale.'
      ].join('\n\n'),
      cta: 'Discover Track360.',
      hashtags: ['Track360', 'Ecommerce', 'OrderTracking']
    })
    assert.deepStrictEqual(mediaPostProblems(showcase, showcaseCheck), [])
    // The same post for content picked as a story reads like a feature sheet.
    const storyCheck = {
      ...check,
      analysis: {
        ...analysis,
        message: { ...analysis.message, postStyle: 'story' as const }
      }
    }
    assert.ok(mediaPostProblems(showcase, storyCheck).some(p => /feature sheet|end on a question/.test(p)))
    // A line per feature control is too many.
    const long = draft({
      ...showcase,
      body: `${showcase.body}\n\n🌙 Light And Dark: match the store whichever look it uses.\n\n🖼️ Logo Upload: your logo on the page.`
    })
    assert.ok(
      mediaPostProblems(long, showcaseCheck).some(p => /^It lists 6 feature lines\./.test(p))
    )
    // The style picked for the content sets the rules the writer gets.
    const prompt = buildWritePrompt(ctx, {
      analysis: { ...showcaseCheck.analysis, fromReference: true },
      targets: [{ platform: 'linkedin', formatId: 'linkedin.post' }],
      notes: ''
    })
    assert.ok(prompt.includes('WRITING A PRODUCT SHOWCASE'))
    assert.ok(!prompt.includes('WRITING FROM A REFERENCE VIDEO'))
    assert.ok(prompt.includes('three to 5 feature lines'))
    const story = buildWritePrompt(ctx, {
      analysis: { ...storyCheck.analysis, fromReference: true },
      targets: [{ platform: 'linkedin', formatId: 'linkedin.post' }],
      notes: ''
    })
    assert.ok(!story.includes('WRITING A PRODUCT SHOWCASE'))
    assert.ok(story.includes('one short paragraph per group of what the media demonstrates'))
  })

  it('sends back capabilities the video does not show, unless the notes say so', () => {
    const claims = draft({
      ...goodPost,
      body: `${goodPost.body}\n\nIt integrates with Shopify and updates in real time, with analytics on every visit.`
    })
    const problems = mediaPostProblems(claims, check)
    const claimed = problems.find(p => /neither the video nor the author's notes show/.test(p))
    assert.ok(claimed, problems.join('\n'))
    assert.match(claimed, /^It claims "integrates", "analytics", "real time", "shopify", which/)
    const told = mediaPostProblems(claims, {
      ...check,
      notes: 'It integrates with Shopify, with live analytics and real-time updates.'
    })
    assert.ok(!told.some(p => /neither the video/.test(p)), told.join('\n'))
  })

  it('drops a feature no frame shows, and sends back a post that names it', () => {
    const guessed: MediaFeature = {
      name: 'Delivery text alerts',
      frames: [],
      shown: '',
      benefit: 'Customers hear about delays',
      value: '',
      priority: 'supporting',
      group: 'Fewer questions',
      terms: ['alerts']
    }
    const { analysis: verified, unverified } = verifiedAnalysis(
      {
        ...analysis,
        message: {
          ...analysis.message,
          features: [
            ...analysis.message.features,
            guessed,
            { ...guessed, name: 'Out of range', frames: [0, 99, 2.5], terms: ['range'] },
            { ...guessed, name: 'Seen twice', frames: [9, 3, 3], terms: ['twice'] }
          ]
        }
      },
      16,
      ''
    )
    assert.deepStrictEqual(unverified.map(f => f.name), ['Delivery text alerts', 'Out of range'])
    assert.deepStrictEqual(
      verified.message.features.map(f => [f.name, f.frames]).slice(-2),
      [['Light and dark designs', [4]], ['Seen twice', [3, 9]]]
    )
    const post = draft({
      ...goodPost,
      body: `${goodPost.body}\n\nCustomers also get alerts when a parcel runs late.`
    })
    const problems = mediaPostProblems(post, { ...check, analysis: verified, unverified })
    assert.ok(
      problems.some(p => /^It names "Delivery text alerts", which none of the video's frames shows\./.test(p)),
      problems.join('\n')
    )
    // Named in the notes, it stays, with no frames.
    const noted = verifiedAnalysis(
      { ...analysis, message: { ...analysis.message, features: [guessed] } },
      16,
      'We also send text alerts on delays.'
    )
    assert.deepStrictEqual(noted.unverified, [])
    assert.deepStrictEqual(noted.analysis.message.features[0]!.frames, [])
  })

  it('never leaves a feature that a caption names as minor', () => {
    const minor = (name: string, terms: string[]): MediaFeature => ({
      name,
      frames: [6],
      shown: '',
      benefit: '',
      value: '',
      priority: 'minor',
      group: 'Safe to publish',
      terms
    })
    const { analysis: ranked } = verifiedAnalysis(
      {
        ...analysis,
        visibleText: ['Check it on mobile before you publish.', 'Dark', 'Save as template'],
        message: {
          ...analysis.message,
          features: [minor('Mobile preview', ['mobile']), minor('Dark mode', ['dark']), minor('Templates', ['template'])]
        }
      },
      16,
      ''
    )
    // A caption card names the first; a label or a button is no caption.
    assert.deepStrictEqual(
      ranked.message.features.map(f => [f.name, f.priority]),
      [
        ['Mobile preview', 'supporting'],
        ['Dark mode', 'minor'],
        ['Templates', 'minor']
      ]
    )
  })

  it("sends back the demo's sample offer quoted as the product's", () => {
    const sampled = {
      ...check,
      analysis: {
        ...analysis,
        message: { ...analysis.message, scaffolding: ['THANKS15', '15% off your next order', '$49'] }
      }
    }
    const post = draft({
      ...goodPost,
      body: goodPost.body.replace('a discount for the next order', 'a 15% discount for the next order')
    })
    const problems = mediaPostProblems(post, sampled)
    assert.ok(
      problems.some(p => /^It names the demo's sample data \("15%"\)/.test(p)),
      problems.join('\n')
    )
    const theirs = mediaPostProblems(post, { ...sampled, notes: 'Our launch offer is 15% off.' })
    assert.ok(!theirs.some(p => /sample data/.test(p)), theirs.join('\n'))
  })

  it('catches advert language, unless the author writes that way', () => {
    const advert = draft({
      ...goodPost,
      body: `${goodPost.body}\n\nIt's a game-changer: a seamless, world-class experience!! Don't miss out.`
    })
    const problems = mediaPostProblems(advert, check)
    const hype = problems.find(p => /reads as an advert/.test(p))
    assert.ok(hype)
    for (const phrase of ['game-changer', 'seamless', 'world-class', "don't miss out"]) {
      assert.ok(hype.includes(phrase), `${phrase} in ${hype}`)
    }
    assert.ok(problems.some(p => /2 exclamation marks/.test(p)))

    const mine = mediaPostProblems(
      draft({ ...goodPost, body: `${goodPost.body}\n\nA seamless handover.` }),
      { ...check, notes: 'We call it a seamless handover.' }
    )
    assert.ok(!mine.some(p => /seamless/.test(p)), mine.join('\n'))
  })

  it('catches invented figures and a post that repeats itself', () => {
    const post = draft({
      ...goodPost,
      body: [
        'Tracking pages cut support tickets by 40%.',
        'Tracking pages keep shoppers. Tracking pages show offers. Tracking pages carry your brand.',
        'Every shopper sees your offers, every shopper sees your logo, every shopper stays.'
      ].join('\n\n')
    })
    const problems = mediaPostProblems(post, check)
    assert.ok(problems.some(p => /"40%"/.test(p)), problems.join('\n'))
    const repeats = problems.find(p => /It repeats itself/.test(p))
    assert.ok(repeats, problems.join('\n'))
    assert.match(repeats, /"every shopper sees" more than once/)
    assert.match(repeats, /opening with "tracking"/)
  })

  it('catches captions retold one after another', () => {
    const post = draft({
      ...goodPost,
      body: [
        'Set your brand once, see it live.',
        'Banners, offers and links, shown to every visitor.',
        'Customers get answers without leaving your brand.'
      ].join('\n\n')
    })
    const problems = mediaPostProblems(post, check)
    assert.ok(
      problems.some(p => /repeats 3 of the video's captions word for word/.test(p)),
      problems.join('\n')
    )
  })

  it('asks for specific hashtags on a professional platform', () => {
    const problems = mediaPostProblems(
      draft({ ...goodPost, hashtags: ['Video', 'OrderTracking'] }),
      check
    )
    assert.ok(problems.some(p => /"#Video" is too general/.test(p)))
  })

  it('asks for a Short title, and checks its description as prose', () => {
    const short = draft({
      platform: 'youtube',
      formatId: 'youtube.short',
      hook: 'Carrier links send shoppers away.',
      body: 'This one keeps them on the store. It is a game-changer.',
      cta: 'Where do yours land?'
    })
    const problems = mediaPostProblems(short, check)
    assert.ok(problems.some(p => /has no title/.test(p)))
    assert.ok(problems.some(p => /game-changer/.test(p)), problems.join('\n'))
    // A caption is not a script: it is not timed.
    assert.ok(!problems.some(p => /seconds to say/.test(p)))
  })

  it('leaves the call to action and the grouping to LinkedIn, and casual tone to casual platforms', () => {
    const insta = draft({
      platform: 'instagram',
      formatId: 'instagram.caption',
      hook: 'Your store, all the way to the doorstep!',
      body: 'Tracking that looks like you!',
      cta: ''
    })
    const problems = mediaPostProblems(insta, check)
    assert.ok(!problems.some(p => /^It has no call to action|running paragraphs/.test(p)), problems.join('\n'))
  })
})

describe('writing checks for posts from media', () => {
  it('counts sentences that walk through steps', () => {
    assert.strictEqual(
      countSequenceOpenings(
        'First, set the brand. Then add offers.\n\nNext, share it. • Finally preview.'
      ),
      4
    )
    assert.strictEqual(countSequenceOpenings('The first thing you see is the logo.'), 0)
  })

  it('finds captions repeated word for word, not quoted or paraphrased ones', () => {
    const captions = ['Customers get answers without leaving your brand.', 'Go.']
    assert.deepStrictEqual(
      findRetoldCaptions('Customers get answers without leaving your brand, fast.', captions),
      ['Customers get answers without leaving your brand.']
    )
    assert.deepStrictEqual(
      findRetoldCaptions('“Customers get answers without leaving your brand.”', captions),
      []
    )
    assert.deepStrictEqual(
      findRetoldCaptions('Shoppers get their answer on your own page.', captions),
      []
    )
  })

  it('finds overused words and repeated phrases (a product name aside) and repeated openings', () => {
    const text =
      'Track360 keeps customers. Track360 shows customers offers. Track360 helps customers. Customers stay with Track360. Customers return to Track360 without leaving your brand, never leaving your brand.'
    const found = findRepeatedWording(text, { ignore: ['Track360'] })
    assert.deepStrictEqual(found.words, [{ word: 'customers', count: 5 }])
    assert.deepStrictEqual(found.phrases, ['leaving your brand'])
    // Three sentences opening on the name still read as a list.
    assert.deepStrictEqual(found.openings, ['track360'])
    const named = findRepeatedWording(text)
    assert.deepStrictEqual(
      named.words.map(w => w.word).sort(),
      ['customers', 'track360']
    )
  })

  it('finds a sentence naming every control, not a pair or a triad', () => {
    assert.deepStrictEqual(
      findLongLists(
        'Set your brand colours, fonts, logo and button shape in one place. Banners, a promo code, a product grid, a delivery promise and social links sit on the page.'
      ).map(l => l.items),
      [4, 5]
    )
    assert.deepStrictEqual(
      findLongLists(
        'Your colours, logo and fonts go on it. If a customer asks, you answer, and they stay. The page is quick, clear and yours.'
      ),
      []
    )
  })

  it('counts list lines, and finds a list announced', () => {
    assert.strictEqual(
      countListLines('Intro\n• One\n• Two\n- Three\n1. Four\n🚚 Five\nPlain line'),
      5
    )
    assert.deepStrictEqual(
      findFeatureSheetPhrases("Here's what it does for you: key features include banners."),
      ["here's what it does", 'key features', 'features include']
    )
    assert.deepStrictEqual(findFeatureSheetPhrases('What it does for your buyers matters.'), [])
  })

  it('reads headings and the list lines under them, emoji headings and emoji bullets apart', () => {
    const text = [
      'Your page, your rules.',
      '',
      'Looks like your own store',
      '• Logo and colours set once, so buyers stay with you.',
      '• A phone preview before anything goes live.',
      '',
      '🎯 Sells while they wait',
      '• A discount for the next order under the status.',
      '',
      '✅ Branded from the first scan to the doorstep',
      '✅ Checked on a phone before customers see it',
      '',
      'What it adds up to',
      'More repeat orders and fewer status questions.',
      '',
      'Loose one',
      '',
      '• Apart from its heading by a paragraph.'
    ].join('\n')
    assert.deepStrictEqual(headingsOf(text), [
      'Looks like your own store',
      '🎯 Sells while they wait',
      'What it adds up to',
      'Loose one'
    ])
    assert.deepStrictEqual(
      listRunsOf(text).map(run => [run.heading, run.items.length]),
      [
        ['Looks like your own store', 2],
        ['🎯 Sells while they wait', 1],
        [null, 2],
        ['Loose one', 1]
      ]
    )
    // Bullets a blank line apart are one run.
    assert.deepStrictEqual(
      listRunsOf('Intro.\n\n• One thing\n\n• Two things\n\n• Three\n\n• Four\n\nEnd.').map(r => r.items.length),
      [4]
    )
    assert.strictEqual(
      withoutHeadings('Sells while they wait\n• A discount.\nPlain end.'),
      '• A discount.\nPlain end.'
    )
  })

  it('reads "Label: what it does" lines as a list, under the line leading into them', () => {
    const text = [
      "Here's the thing: a status page alone ends the visit.",
      '',
      'With AI-powered recommendations, you can:',
      '',
      'Frequently Bought Together: Suggest what customers usually buy with their order.',
      '',
      'Custom Rules: Decide which products are always or never suggested together.',
      '',
      'The result? Suggestions that fit every order.',
      '',
      'Discover it: https://example.com/'
    ].join('\n')
    assert.deepStrictEqual(headingsOf(text), ['With AI-powered recommendations, you can:'])
    assert.deepStrictEqual(
      listRunsOf(text).map(run => [run.heading, run.items.length]),
      [['With AI-powered recommendations, you can:', 2]]
    )
    // One on its own is a sentence, and a link after a colon is no label.
    assert.deepStrictEqual(listRunsOf("Here's the thing: it ends there.\n\nPlain end."), [])
    assert.deepStrictEqual(listRunsOf('Discover it: https://a.com/\nSee it: https://b.com/'), [])
    // "•" lines and labeled lines a blank line apart are two lists.
    assert.deepStrictEqual(
      listRunsOf('• One thing to say here.\n\nRules: Two things to say.\n\nTests: Three things to say.').map(
        run => run.items.length
      ),
      [1, 2]
    )
    assert.strictEqual(
      itemTextOf('• Custom Rules: Decide what is suggested.'),
      'Decide what is suggested.'
    )
    assert.strictEqual(itemTextOf('• A discount for the next order.'), 'A discount for the next order.')
  })

  it('finds the screen described, not ordinary words', () => {
    assert.deepStrictEqual(
      findInterfaceNarration(
        'Click Save in the editor, then open the Marketing tab and a Desktop and Mobile toggle. Each block switches on or off from the sidebar.'
      ).sort(),
      // One match per kind: the first control named by its label.
      ['click', 'in the editor', 'sidebar', 'switches on or off', 'the marketing tab', 'toggle'].sort()
    )
    assert.deepStrictEqual(
      findInterfaceNarration(
        'Turn tracking into a sales channel. The team keeps tabs on orders, and a button on the page lets buyers track another one. Check it on a phone in the field.'
      ),
      []
    )
  })

  it('finds results promised, not results made possible', () => {
    assert.deepStrictEqual(
      findPromisedResults(
        'Guaranteed: it will double your repeat sales, cuts support tickets by half and is proven to lift conversion.'
      ).sort(),
      ['cuts support tickets by half', 'guaranteed', 'proven to', 'will double'].sort()
    )
    assert.deepStrictEqual(
      findPromisedResults(
        'Every tracking visit becomes a chance to sell again, and buyers will see your brand. It can reduce the questions your team answers by keeping the status on your page.'
      ),
      []
    )
  })

  it('finds a sentence that says again what an earlier paragraph said', () => {
    assert.deepStrictEqual(
      findRestatedSentences(
        'That is where they leave your brand.\n\nThe page sells.\n\nThey get it all without leaving your brand.'
      ),
      [
        {
          first: 'That is where they leave your brand.',
          again: 'They get it all without leaving your brand.'
        }
      ]
    )
    // In one paragraph, or a word or two shared with a longer sentence: no.
    assert.deepStrictEqual(
      findRestatedSentences(
        'Your brand stays. Your brand sells.\n\nCustomers check the brand page before buying again.'
      ),
      []
    )
    // Names expected to recur do not count.
    assert.deepStrictEqual(
      findRestatedSentences('Track360 pages convert.\n\nTrack360 pages convert visitors.', {
        ignore: ['Track360']
      }),
      [{ first: 'Track360 pages convert.', again: 'Track360 pages convert visitors.' }]
    )
  })

  it('finds capabilities the evidence does not show', () => {
    assert.deepStrictEqual(
      findUnsupportedCapabilities(
        'It syncs with your Shopify store, sends SMS alerts and uses AI to predict delays.',
        'A tracking page editor with banners.'
      ),
      ['syncs with your', 'ai', 'sms', 'shopify']
    )
    assert.deepStrictEqual(
      findUnsupportedCapabilities(
        'It connects to your Shopify store.',
        'Connect your Shopify store in Settings.'
      ),
      []
    )
    // "AI" only as a word; "the app" is the product itself.
    assert.deepStrictEqual(
      findUnsupportedCapabilities('Said plainly, the app keeps buyers on your page.', ''),
      []
    )
  })

  it('finds hype and generic AI phrasing', () => {
    assert.deepStrictEqual(
      findPromotionalPhrases(
        'The ultimate solution: industry-leading, effortless, and it will skyrocket results. Unlock the power of tracking.'
      ).sort(),
      ['effortless', 'industry-leading', 'skyrocket', 'the ultimate solution', 'unlock the power'].sort()
    )
    assert.deepStrictEqual(findPromotionalPhrases('A tracking page in your colours.'), [])
    // Urgency is an order opening a sentence, not the words anywhere.
    assert.deepStrictEqual(findPromotionalPhrases('Great deal. Order now!'), ['order now'])
    assert.deepStrictEqual(
      findPromotionalPhrases(
        'Customers checking their order now see your offer. It adds buy now, pay later at checkout.'
      ),
      []
    )
  })
})

describe('what a post from media covers', () => {
  const feature = (
    name: string,
    terms: string[],
    priority: MediaFeature['priority'] = 'lead',
    group = name,
    frames = [1]
  ): MediaFeature => ({
    name,
    frames,
    shown: '',
    benefit: '',
    value: '',
    priority,
    group,
    terms
  })

  it('finds a feature by its words, stems and spellings included', () => {
    const features = [
      feature('Customisation', ['customise']),
      feature('Banners', ['banner']),
      feature('Sharing link', ['link']),
      feature('Analytics', ['analytics'], 'minor')
    ]
    assert.deepStrictEqual(
      missingFeatures('You can customize it and add banners. More on LinkedIn.', features).map(
        f => f.name
      ),
      // "LinkedIn" is not "link"; a minor feature is never asked for.
      ['Sharing link']
    )
    assert.deepStrictEqual(
      missingFeatures('Share one link everywhere; customisation takes a minute; one banner.', features),
      []
    )
  })

  it("falls back to a feature's name when it has no terms", () => {
    assert.deepStrictEqual(
      missingFeatures('A mobile view for shoppers.', [feature('Mobile preview', [])]),
      []
    )
    assert.strictEqual(
      missingFeatures('Your colours.', [feature('Mobile preview', [])]).length,
      1
    )
  })

  it('groups features by the outcome they serve, the strongest group first', () => {
    const features = [
      feature('Dark mode', ['dark'], 'minor', 'Looks like your store'),
      feature('Offers', ['offer'], 'supporting', 'Sells while they wait'),
      feature('Brand styling', ['brand'], 'lead', 'looks like  your store'),
      feature('Extras', ['extra'], 'minor', 'Odds and ends')
    ]
    assert.deepStrictEqual(
      featureGroups(features).map(g => [g.name, g.features.map(f => f.name)]),
      [
        ['Looks like your store', ['Brand styling', 'Dark mode']],
        ['Sells while they wait', ['Offers']],
        ['Odds and ends', ['Extras']]
      ]
    )
    // A group of minor features is not carried.
    assert.deepStrictEqual(
      groupsToCover(features).map(g => g.name),
      ['Looks like your store', 'Sells while they wait']
    )
  })

  it('asks for every lead and supporting feature, never a minor one', () => {
    const features = [
      feature('Brand styling', ['brand'], 'lead', 'Looks like your store'),
      feature('Mobile preview', ['mobile'], 'supporting', 'Looks like your store'),
      feature('Offers', ['offer'], 'lead', 'Sells'),
      feature('Preview link', ['preview'], 'supporting', 'Checked first'),
      feature('Share link', ['share'], 'supporting', 'Checked first'),
      feature('Dark mode', ['dark'], 'minor', 'Looks like your store')
    ]
    assert.deepStrictEqual(
      missingFeatures('Your brand, everywhere.', features).map(f => f.name),
      ['Mobile preview', 'Offers', 'Preview link', 'Share link']
    )
    assert.deepStrictEqual(
      missingFeatures('Your brand on mobile, with offers; preview it, then share it once.', features),
      []
    )
  })

  it('finds hashtags in the text, not link anchors or numbers', () => {
    assert.deepStrictEqual(
      hashtagsInText('See example.com/page#pricing, we are #1, built for #ecommerce and #CX. #ecommerce'),
      ['#ecommerce', '#CX']
    )
  })

  it('finds narration of the media, not ordinary business language', () => {
    assert.deepStrictEqual(
      findMediaNarration(
        'In this demo you get a page. This video shows the editor. The moment worth watching is the last scene.'
      ).sort(),
      ['in this demo', 'last scene', 'moment worth watching', 'this video shows'].sort()
    )
    assert.deepStrictEqual(
      findMediaNarration(
        'The first screen your buyer sees after checkout. Watch for delays at 9:30. You can see the status on your phone.'
      ),
      []
    )
  })
})

/**
 * The post the author approved as the benchmark (ChatGPT's, from the
 * Track360 AI recommendations video, 2026-12-11), the post the tool wrote
 * from the same video, and the video as the analysis would describe it.
 */
const recommendations: MediaAnalysis = {
  summary:
    'A product video for AI product recommendations in Track360: suggested products on the order tracking page, the signals and rules behind them, and a test box.',
  details: [
    'A tracking page with a "You might also like" product grid',
    'Weights for frequently bought together, cross-sell and best sellers',
    'A rule pairing boots with socks',
    'A test box where a shopper query returns suggested products'
  ],
  visibleText: ['You might also like', 'Frequently bought together', 'Cross-sell', 'Best sellers', 'track360.tdccommerce.com'],
  mood: 'Clean product demo',
  uncertain: [],
  spoken: { intent: '', ideas: [], takeaways: [] },
  message: {
    kind: 'product',
    subject: 'AI product recommendations in Track360',
    problem: 'The tracking page answers where the order is, and then the customer leaves.',
    audience: 'Online store owners and ecommerce teams',
    industry: 'ecommerce',
    stakes: 'A customer checking an order is paying attention, and a page that only shows status lets that moment pass.',
    value: 'Every order check can show products that fit what the customer bought.',
    features: [
      {
        name: 'AI catalog understanding',
        priority: 'lead',
        group: 'Relevant suggestions for every order',
        frames: [3],
        terms: ['catalog'],
        shown: 'The AI reads the product catalog',
        benefit: 'Suggestions fit each order without manual setup',
        value: 'Less manual merchandising'
      },
      {
        name: 'Frequently bought together',
        priority: 'lead',
        group: 'More sales from every order',
        frames: [5],
        terms: ['together'],
        shown: 'A frequently bought together weight',
        benefit: 'Suggest what customers buy alongside their order',
        value: 'Higher order value'
      },
      {
        name: 'Custom recommendation rules',
        priority: 'lead',
        group: 'You stay in control',
        frames: [7],
        terms: ['rules'],
        shown: 'Weights, and rules to always or never pair products',
        benefit: 'Decide what gets suggested',
        value: 'Suggestions that match the business'
      }
    ],
    impact: [
      { area: 'revenue', outcome: 'Every delivery check becomes a chance to raise order value.', basis: 'Frequently bought together' }
    ],
    scaffolding: ['boots with socks', 'Northwind Outfitters'],
    postStyle: 'showcase'
  }
}

const benchmark = draft({
  hook: [
    'Your customer has placed an order. But does the shopping journey really have to end there?',
    'What if every order could become an opportunity for another sale?'
  ].join('\n\n'),
  body: [
    'Introducing AI-Powered Product Recommendations in Track360!',
    'Track360 goes beyond shipment tracking to help eCommerce businesses create smarter product discovery and drive additional revenue.',
    'With AI-powered recommendations, you can:',
    'AI-Driven Product Discovery: AI analyzes your product catalog to understand products and identify relevant recommendations.',
    'Frequently Bought Together: Suggest complementary products customers are likely to purchase together by mapping the applications of the products.',
    'Smart Cross-Selling & Upselling: Recommend relevant alternatives and products that add more value to every purchase.',
    'Customizable Recommendation Rules: Control recommendation strategies, adjust their priority, and define which products should always—or never—be recommended together.',
    'The result? More relevant product suggestions, better shopping experiences, and new opportunities to increase average order value and repeat purchases.',
    "Don't let the customer journey end at checkout. Make every delivery an opportunity to sell more."
  ].join('\n\n'),
  // On LinkedIn the link goes in the first comment.
  cta: 'Discover Track360: the link is in the first comment.',
  firstComment: 'https://track360.tdccommerce.com/',
  hashtags: ['Track360', 'ProductRecommendations', 'EcommerceGrowth']
})

const toolPost = draft({
  hook: "How do you turn a 'where is my order?' visit into a repeat sale? Most tracking pages just answer the question and stop.",
  body: [
    "On Track360, the tracking page becomes the place where a customer sees a 'You might also like' grid while they wait for their parcel.",
    'The first question for your team is who decides what gets suggested. You do. Choose the signals, such as frequently bought together, cross-sell or best sellers, and set how much each one counts. Add your own product knowledge as well: always pair boots with socks, or keep two products apart.',
    "The second question is whether the suggestions fit. Each order gets products that match what's in the box. The AI reads your catalog in the background, which saves manual setup."
  ].join('\n\n'),
  cta: 'If your tracking page could recommend one next purchase for a typical order, which product would you want it to be? Explore the platform on the Track360 website.',
  hashtags: ['ShipmentTracking', 'EcommerceOperations', 'RepeatPurchases']
})

describe('the benchmark the author approved, and the post the tool wrote', () => {
  const { ctx } = goldenCases()[0]!
  const check = { ctx, kind: 'video' as const, analysis: recommendations, notes: '' }

  it("passes the benchmark's shape: a lead-in over labeled features, its link shown in the video", () => {
    const problems = mediaPostProblems(benchmark, check)
    // It leans on "product" ten times, which the rewrite is asked to vary;
    // nothing else is sent back.
    assert.deepStrictEqual(
      problems.filter(p => !/^It repeats itself: "product" \d+ times\. Vary/.test(p)),
      []
    )
    // A link the video does not show is a guess at the address.
    const unseen = mediaPostProblems(benchmark, {
      ...check,
      analysis: { ...recommendations, visibleText: recommendations.visibleText.slice(0, -1) }
    })
    assert.ok(unseen.some(p => /track360\.tdccommerce\.com.* is not from this post's evidence/.test(p)), unseen.join('\n'))
  })

  it("sends the tool's post back for what makes it read like the video's narration", () => {
    const problems = mediaPostProblems(toolPost, check)
    const has = (pattern: RegExp) =>
      assert.ok(problems.some(p => pattern.test(p)), `${pattern}\n${problems.join('\n')}`)
    has(/^"Most tracking pages" speaks for every business of a kind/)
    has(/^"You might also like" quotes a label from the screen\. Name the capability as a buyer would search for it \(AI product recommendations in Track360\)/)
    has(/^It names the demo's sample data \("boots with socks"\)/)
    has(/^The call to action asks for two things/)
    has(/^It tells what the video demonstrates in running paragraphs/)
    has(/^None of the hashtags \(#ShipmentTracking #EcommerceOperations #RepeatPurchases\) names what the post is about/)
  })

  it("never takes an approved example's wording for the author's own", () => {
    const hyped = draft({ ...benchmark, body: `${benchmark.body}\n\nIt is a game-changer for every store.` })
    const approved = {
      ...check,
      ctx: {
        ...ctx,
        samplePosts: [
          ...ctx.samplePosts,
          { ...ctx.samplePosts[0]!, id: 'approved', content: 'This is a game-changer.', exampleSource: 'ai-import' as const }
        ]
      }
    }
    const problems = mediaPostProblems(hyped, approved)
    assert.ok(problems.some(p => /"game-changer" reads as an advert/.test(p)), problems.join('\n'))
  })

  it('finds generalisations, quoted screen labels, off-subject hashtags, two asks and links on screen', () => {
    assert.deepStrictEqual(
      generalisationsIn('Most tracking pages stop there. Most of your buyers stay. It shows the most relevant products.'),
      ['Most tracking pages']
    )
    assert.deepStrictEqual(
      quotedScreenText(
        "A 'You might also like' grid, a \"where is my order?\" visit, and “Best sellers” first.",
        ['You might also like', 'Best sellers', 'Frequently bought together']
      ),
      ['You might also like', 'Best sellers']
    )
    // An apostrophe is no quotation mark.
    assert.deepStrictEqual(quotedScreenText("The store's page and it's grid.", ['s page and it']), [])
    assert.ok(hashtagsNameSubject(['Ecommerce', 'ProductRecommendations'], 'AI product recommendations in Track360'))
    assert.ok(hashtagsNameSubject(['Track360'], 'AI product recommendations in Track360'))
    assert.ok(!hashtagsNameSubject(['ShipmentTracking', 'RepeatPurchases'], 'AI product recommendations in Track360'))
    assert.deepStrictEqual(
      twoAsksIn('Which product would it be? Explore the platform on the website.'),
      { question: 'Which product would it be?', step: 'Explore the platform on the website.' }
    )
    assert.strictEqual(twoAsksIn('Which product would your store suggest first?'), null)
    // A sample product shortened ("hiking boots") is still the demo's.
    assert.deepStrictEqual(sampleNamesOf('Summit Hiking Boots'), ['Summit Hiking Boots', 'Hiking Boots'])
    assert.deepStrictEqual(sampleNamesOf('Thanks for your order: 15% off your next one'), ['Thanks for your order: 15% off your next one'])
    assert.deepStrictEqual(sampleNamesOf('Alpine 45L Backpack'), ['Alpine 45L Backpack'])
    assert.strictEqual(twoAsksIn('Discover Track360: the link is in the first comment.'), null)
    assert.deepStrictEqual(
      mediaLinksOf({ ...recommendations, visibleText: ['Visit track360.tdccommerce.com.', 'Node 2.0'], transcript: 'Go to https://example.com/start today' }),
      ['https://track360.tdccommerce.com', 'https://example.com/start']
    )
  })
})
