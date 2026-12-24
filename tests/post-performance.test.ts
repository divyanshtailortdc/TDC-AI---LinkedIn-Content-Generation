import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildPerformanceLessonsPrompt,
  type PromptPost
} from '../src/lib/ai/skills/performance-lessons/prompt'
import { renderFeedbackSection } from '../src/lib/ai/context-blocks'
import {
  buildStats,
  chooseMeasure,
  hasContrast,
  localDayHour,
  rankPosts,
  statFacts,
  type PerformancePost
} from '../src/lib/performance/analyze'
import { acceptLessons, lessonId, withoutLabels, type LabelledPost } from '../src/lib/performance/lessons'
import {
  EMPTY_METRICS,
  fromProviderMetrics,
  interactionsOf,
  MetricInputError,
  parseMetricInput,
  pickMetrics,
  type MetricValues
} from '../src/lib/performance/numbers'
import {
  renderPerformanceForIdeas,
  renderPerformanceForPosts
} from '../src/lib/performance/render'
import {
  bestPostingTime,
  describePostingTime,
  formatClock,
  nextPostingSlot,
  postingTimeBasis
} from '../src/lib/performance/timing'
import type { PerformanceContext } from '../src/lib/performance/types'
import {
  identityHasNews,
  isWeeklySendTime,
  weeklyLines,
  weeklySubject,
  type WeeklyIdentity
} from '../src/lib/performance/weekly'
import { weeklyResultsEmail } from '../src/lib/email/templates'
import { getPostMetrics } from '../src/lib/publishing/buffer/api'
import { PlatformApiError } from '../src/lib/publishing/errors'
import { goldenCases } from './fixtures/generation'

const NOW = new Date('2026-12-21T12:00:00Z')
const DAY = 24 * 3_600_000

const metrics = (m: Partial<MetricValues>): MetricValues => ({ ...EMPTY_METRICS, ...m })

let n = 0
function post(overrides: Partial<PerformancePost> & { metrics: MetricValues }): PerformancePost {
  n++
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    platform: 'linkedin',
    postType: 'text',
    hook: `Post ${n} opens here.`,
    body: 'A body of a few words.',
    topic: null,
    goal: null,
    postedAt: new Date(NOW.getTime() - 5 * DAY),
    source: 'manual',
    ...overrides
  }
}

describe('post performance: numbers', () => {
  it("reads Buffer's metric list into columns, keeping the rest as extra", () => {
    const { values, extra } = fromProviderMetrics([
      { type: 'reactions', value: 40, unit: 'count' },
      { type: 'likes', value: 30, unit: 'count' },
      { type: 'comments', value: 6, unit: 'count' },
      { type: 'retweets', value: 2, unit: 'count' },
      { type: 'impressions', value: 1200, unit: 'count' },
      { type: 'engagementRate', value: 4.5, unit: 'percentage' },
      { type: 'follows', value: 3, unit: 'count' }
    ])
    assert.equal(values.reactions, 40, "Facebook's likes are part of reactions, not added to them")
    assert.equal(values.comments, 6)
    assert.equal(values.reposts, 2)
    assert.equal(values.impressions, 1200)
    assert.equal(values.engagementRate, 4.5)
    assert.equal(values.shares, null, 'a metric not reported stays null, never 0')
    assert.deepEqual(extra, { follows: 3, likes: 30 })
  })

  it('reads likes as reactions when reactions is missing, and a 0 audience beside interactions as not reported', () => {
    const { values } = fromProviderMetrics([
      { type: 'likes', value: 12, unit: 'count' },
      { type: 'reach', value: 0, unit: 'count' },
      { type: 'views', value: 900, unit: 'count' }
    ])
    assert.equal(values.reactions, 12)
    assert.equal(values.reach, null)
    assert.equal(values.views, 900)
  })

  it('sums interactions and keeps null when none was reported', () => {
    assert.equal(interactionsOf(metrics({ reactions: 10, comments: 2, saves: 3 })), 15)
    assert.equal(interactionsOf(metrics({ impressions: 500 })), null)
  })

  it('accepts typed numbers in common shapes and refuses the rest', () => {
    assert.equal(parseMetricInput('1,200'), 1200)
    assert.equal(parseMetricInput('1.2k'), 1200)
    assert.equal(parseMetricInput(' 3M '), 3_000_000)
    assert.equal(parseMetricInput(''), null)
    assert.equal(parseMetricInput(null), null)
    assert.equal(parseMetricInput(42), 42)
    assert.throws(() => parseMetricInput('-5'), MetricInputError)
    assert.throws(() => parseMetricInput('lots'), MetricInputError)
  })

  it("prefers Buffer's numbers, then the author's, never a refused or empty row", () => {
    const at = new Date()
    const manual = { source: 'manual' as const, values: metrics({ reactions: 5 }), recordedAt: at }
    const refused = { source: 'automatic' as const, values: EMPTY_METRICS, error: 'refused', recordedAt: at }
    const automatic = { source: 'automatic' as const, values: metrics({ reactions: 9 }), recordedAt: at }
    assert.equal(pickMetrics([manual, refused]), manual)
    assert.equal(pickMetrics([manual, automatic]), automatic)
    assert.equal(pickMetrics([refused]), null)
  })
})

describe('post performance: ranking and comparisons', () => {
  it('compares on engagement rate when most posts have impressions, else on interactions', () => {
    assert.deepEqual(
      chooseMeasure([
        { metrics: metrics({ impressions: 1000, reactions: 10 }) },
        { metrics: metrics({ impressions: 800, reactions: 4 }) },
        { metrics: metrics({ reactions: 7 }) }
      ]),
      { measure: 'engagement_rate', denominator: 'impressions' }
    )
    assert.deepEqual(
      chooseMeasure([
        { metrics: metrics({ reactions: 10 }) },
        { metrics: metrics({ impressions: 800, reactions: 4 }) },
        { metrics: metrics({ reactions: 7 }) }
      ]),
      { measure: 'interactions', denominator: null }
    )
  })

  it('ranks against the median, tiers only clear outliers, and leaves new posts out until they settle', () => {
    const posts = [
      post({ metrics: metrics({ impressions: 1000, reactions: 80 }) }), // 8%
      post({ metrics: metrics({ impressions: 1000, reactions: 60 }) }), // 6%
      post({ metrics: metrics({ impressions: 1000, reactions: 30 }) }), // 3%
      post({ metrics: metrics({ impressions: 1000, reactions: 30 }) }),
      post({ metrics: metrics({ impressions: 1000, reactions: 10 }) }), // 1%
      post({ metrics: metrics({ impressions: 1000, reactions: 8 }) }),
      post({ metrics: metrics({ impressions: 100, reactions: 90 }) , postedAt: new Date(NOW.getTime() - 3_600_000) })
    ]
    const ranking = rankPosts(posts, NOW)
    assert.equal(ranking.measure, 'engagement_rate')
    assert.equal(ranking.ranked.length, 6)
    assert.deepEqual(ranking.settling, [posts[6]!.id])
    assert.equal(ranking.median, 3)
    assert.deepEqual(
      ranking.ranked.map(r => r.tier),
      ['top', 'top', 'middle', 'middle', 'bottom', 'bottom']
    )
    assert.ok(ranking.ranked[0]!.relative > 2.5)
    assert.ok(hasContrast(ranking))
  })

  it('marks no one when results are even', () => {
    const posts = Array.from({ length: 6 }, (_, i) =>
      post({ metrics: metrics({ impressions: 1000, reactions: 50 + i }) })
    )
    const ranking = rankPosts(posts, NOW)
    assert.ok(ranking.ranked.every(r => r.tier === 'middle'))
    assert.equal(hasContrast(ranking), false)
  })

  it('needs five posts before there is contrast to learn from', () => {
    const posts = [80, 60, 30, 10].map(r => post({ metrics: metrics({ reactions: r }) }))
    assert.equal(hasContrast(rankPosts(posts, NOW)), false)
  })

  it('groups posts by type, leaves groups of one out, and states clear differences as facts', () => {
    const posts = [
      post({ postType: 'carousel', metrics: metrics({ impressions: 1000, reactions: 90 }) }),
      post({ postType: 'carousel', metrics: metrics({ impressions: 1000, reactions: 70 }) }),
      post({ postType: 'text', metrics: metrics({ impressions: 1000, reactions: 30 }) }),
      post({ postType: 'text', metrics: metrics({ impressions: 1000, reactions: 20 }) }),
      post({ postType: 'text', metrics: metrics({ impressions: 1000, reactions: 25 }) }),
      post({ postType: 'video', metrics: metrics({ impressions: 1000, reactions: 5 }) })
    ]
    const ranking = rankPosts(posts, NOW)
    const stats = buildStats(posts, ranking, 'UTC')
    assert.deepEqual(
      stats.byType.map(b => [b.key, b.posts]),
      [
        ['carousel', 2],
        ['text', 3]
      ]
    )
    assert.ok(stats.byType[0]!.lift > 2)
    const facts = statFacts(stats)
    assert.ok(facts.some(f => f.startsWith('post type: "Carousel"')), facts.join('\n'))
  })

  it('reads the weekday and hour in the identity time zone', () => {
    // 23:30 UTC on a Sunday is Monday morning in Kolkata.
    const at = new Date('2026-12-20T23:30:00Z')
    assert.deepEqual(localDayHour(at, 'UTC'), { day: 0, hour: 23 })
    assert.deepEqual(localDayHour(at, 'Asia/Kolkata'), { day: 1, hour: 5 })
    assert.deepEqual(localDayHour(at, 'Not/AZone'), { day: 0, hour: 23 })
  })
})

describe('post performance: lessons', () => {
  const labels = new Map<string, LabelledPost>([
    ['T1', { postId: 'p1', side: 'top' }],
    ['T2', { postId: 'p2', side: 'top' }],
    ['T3', { postId: 'p3', side: 'top' }],
    ['W1', { postId: 'p4', side: 'weak' }],
    ['W2', { postId: 'p5', side: 'weak' }]
  ])
  const lesson = (
    l: Partial<{ kind: 'topic' | 'opening'; direction: 'do' | 'avoid'; lesson: string; evidence: string[] }>
  ) => ({
    kind: 'topic' as const,
    direction: 'do' as const,
    lesson: "Lead with one customer's before-and-after, in their words.",
    why: 'T1 and T2 did 2.4× and 1.9× the usual.',
    evidence: ['T1', 'T2'],
    ...l
  })

  it('keeps a lesson only when the posts it rests on are mostly on its side', () => {
    const kept = acceptLessons(
      {
        lessons: [
          lesson({}),
          lesson({ lesson: 'Open on a scene from the warehouse floor.', evidence: ['T1'] }),
          lesson({ lesson: 'Write about product launches.', evidence: ['T1', 'W1', 'W2'] }),
          lesson({ direction: 'avoid', lesson: 'Skip announcements with no story behind them.', evidence: ['W1', 'W2'] }),
          lesson({ direction: 'avoid', lesson: 'Avoid long lists.', evidence: ['T1', 'T2', 'W1'] }),
          lesson({ lesson: 'Cite invented posts.', evidence: ['T9', 'T8'] })
        ]
      },
      labels,
      []
    )
    assert.deepEqual(
      kept.map(k => k.lesson),
      ["Lead with one customer's before-and-after, in their words.", 'Skip announcements with no story behind them.']
    )
    assert.deepEqual(kept[0]!.evidence, ['p1', 'p2'])
  })

  it('never brings back a lesson the author turned off, or one saying nearly the same', () => {
    const off = lesson({})
    const kept = acceptLessons(
      {
        lessons: [
          lesson({}),
          lesson({ lesson: "Lead with a customer's before-and-after, in their own words." }),
          lesson({ kind: 'opening', lesson: 'Open with a plain figure from the post.', evidence: ['T2', 'T3'] })
        ]
      },
      labels,
      [{ id: lessonId(off.kind, off.direction, off.lesson), kind: off.kind, direction: off.direction, lesson: off.lesson }]
    )
    assert.deepEqual(kept.map(k => k.lesson), ['Open with a plain figure from the post.'])
  })

  it('writes the post labels out, since the author never sees them', () => {
    assert.equal(
      withoutLabels('T1, T2 and T3 each told one case and ran 1.8× to 2.1× the usual.', labels),
      'Three of the better posts each told one case and ran 1.8× to 2.1× the usual.'
    )
    assert.equal(
      withoutLabels('Unlike W1 and W2, which gave advice. T2 opened on a figure (W1/W2 did not).', labels),
      'Unlike two of the weaker posts, which gave advice. One of the better posts opened on a figure (two of the weaker posts did not).'
    )
    assert.equal(
      withoutLabels('All three best posts (T1–T3, 1.8× to 2.1× the usual) told a case.', labels),
      'All three best posts (three of the better posts, 1.8× to 2.1× the usual) told a case.'
    )
    // A label the model was not shown stays as written, and so does a range reaching one.
    assert.equal(withoutLabels('T1-T4 did well.', labels), 'T1-T4 did well.')
    assert.equal(withoutLabels('Our W9 forms and T4 lines.', labels), 'Our W9 forms and T4 lines.')
    const [kept] = acceptLessons({ lessons: [lesson({})] }, labels, [])
    assert.equal(kept!.why, 'Two of the better posts did 2.4× and 1.9× the usual.')
  })

  it('gives the same wording the same id', () => {
    assert.equal(lessonId('topic', 'do', 'Lead  with stories.'), lessonId('topic', 'do', 'lead with stories.'))
    assert.notEqual(lessonId('topic', 'do', 'Lead with stories.'), lessonId('topic', 'avoid', 'Lead with stories.'))
  })

  it('shows the model both sides, the measured facts and what was turned off', () => {
    const p = (label: string): PromptPost => ({
      label,
      postType: 'image',
      relative: 2.1,
      numbers: '1.2k impressions, 48 reactions',
      topic: 'Spring menu',
      text: 'Hook\n\nBody'
    })
    const prompt = buildPerformanceLessonsPrompt({
      account: 'Northwind Studio',
      platform: 'instagram',
      measure: 'interactions per impression',
      top: [p('T1')],
      weak: [p('W1')],
      facts: ['post type: "Carousel" posts did 2.1× the usual (3 posts)'],
      off: ['Post more memes.']
    })
    assert.match(prompt, /PLATFORM: Instagram/)
    assert.match(prompt, /T1 — image, 2\.1× the usual \(1\.2k impressions, 48 reactions\); idea: Spring menu/)
    assert.match(prompt, /WEAKER POSTS/)
    assert.match(prompt, /MEASURED OVER ALL POSTS WITH RESULTS/)
    assert.match(prompt, /- Post more memes\./)
  })
})

describe('post performance: prompts', () => {
  const performance: PerformanceContext = {
    platforms: [
      {
        platform: 'linkedin',
        measure: 'engagement_rate',
        postsWithResults: 9,
        summary: 'Customer stories beat announcements.',
        lessons: [
          { id: 'a1', kind: 'topic', direction: 'do', lesson: 'Write about one customer at a time.', why: '', evidence: [] },
          { id: 'a2', kind: 'opening', direction: 'avoid', lesson: 'Avoid opening with a question.', why: '', evidence: [] }
        ],
        facts: ['post type: "Carousel" posts did 1.8× the usual (3 posts)', 'weekday: "Tuesday" posts did 1.5× the usual (2 posts)'],
        bestOpenings: ['We lost our biggest client in March.']
      }
    ]
  }

  it('says nothing without results', () => {
    assert.equal(renderPerformanceForIdeas(undefined), '')
    assert.equal(renderPerformanceForPosts(undefined, 'linkedin'), '')
    assert.equal(renderPerformanceForPosts(performance, 'instagram'), '')
    assert.equal(renderPerformanceForPosts(performance, null), '')
  })

  it('gives ideation the subject lessons and post types, never openings or timing', () => {
    const text = renderPerformanceForIdeas(performance)
    assert.match(text, /WHAT THIS AUDIENCE RESPONDED TO/)
    assert.match(text, /LinkedIn \(9 posts with results\)/)
    assert.match(text, /Do: Write about one customer at a time\./)
    assert.match(text, /Measured: post type/)
    assert.doesNotMatch(text, /opening with a question/)
    assert.doesNotMatch(text, /Tuesday/)
  })

  it("gives a platform's posts every lesson and the best openings, never timing", () => {
    const text = renderPerformanceForPosts(performance, 'linkedin')
    assert.match(text, /WHAT PERFORMED ON LINKEDIN/)
    assert.match(text, /Avoid: Avoid opening with a question\./)
    assert.match(text, /- We lost our biggest client in March\./)
    assert.doesNotMatch(text, /Tuesday/)
  })

  it('adds the block to a platform drafting prompt only when results taught something', () => {
    const ctx = goldenCases().find(c => c.name === 'full-company')!.ctx
    const heading = 'REVIEWER FEEDBACK'
    const before = renderFeedbackSection(ctx, 'posts', 'linkedin', heading)
    assert.doesNotMatch(before, /WHAT PERFORMED/)
    const after = renderFeedbackSection({ ...ctx, performance }, 'posts', 'linkedin', heading)
    assert.ok(after.startsWith(before), 'the feedback section stays as it was, with the block after it')
    assert.match(after, /WHAT PERFORMED ON LINKEDIN/)
    // Shared instructions (no platform) and blogs stay unchanged.
    assert.equal(renderFeedbackSection({ ...ctx, performance }, 'posts', null, heading), renderFeedbackSection(ctx, 'posts', null, heading))
    assert.equal(renderFeedbackSection({ ...ctx, performance }, 'blogs', 'blog', heading), renderFeedbackSection(ctx, 'blogs', 'blog', heading))
  })
})

describe("post performance: reading Buffer's results", () => {
  const stub = (status: number, body: unknown): typeof fetch =>
    (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as typeof fetch

  it('reads the metrics and when Buffer last updated them', async () => {
    const read = await getPostMetrics(
      {
        apiKey: 'key',
        fetchFn: stub(200, {
          data: {
            post: {
              id: 'b1',
              metrics: [
                { type: 'reactions', value: 12, unit: 'count' },
                { type: 'engagementRate', value: 3.2, unit: 'percentage' },
                { type: null, value: 1 }
              ],
              metricsUpdatedAt: '2026-12-20T08:00:00Z'
            }
          }
        })
      },
      'b1'
    )
    assert.deepEqual(read.metrics, [
      { type: 'reactions', value: 12, unit: 'count' },
      { type: 'engagementRate', value: 3.2, unit: 'percentage' }
    ])
    assert.equal(read.updatedAt?.toISOString(), '2026-12-20T08:00:00.000Z')
  })

  it('returns null metrics while Buffer has none yet', async () => {
    const read = await getPostMetrics(
      { apiKey: 'key', fetchFn: stub(200, { data: { post: { id: 'b1', metrics: null, metricsUpdatedAt: null } } }) },
      'b1'
    )
    assert.equal(read.metrics, null)
    assert.equal(read.updatedAt, null)
  })

  it('reports a key without insights access as missing permission', async () => {
    await assert.rejects(
      getPostMetrics(
        { apiKey: 'key', fetchFn: stub(200, { errors: [{ message: 'Not allowed', extensions: { code: 'FORBIDDEN' } }] }) },
        'b1'
      ),
      (err: unknown) => err instanceof PlatformApiError && err.code === 'missing_permission'
    )
  })
})

describe('post performance: best time to post', () => {
  // December in Chicago is UTC-6. 1 December 2026 is a Tuesday.
  const zone = 'America/Chicago'
  const at = (iso: string) => new Date(iso)
  const rate = (r: number) => metrics({ impressions: 1000, reactions: r * 10 })
  const evening = [
    post({ postedAt: at('2026-12-02T00:00:00Z'), metrics: rate(6) }), // Tue 18:00
    post({ postedAt: at('2026-12-09T01:00:00Z'), metrics: rate(6) }), // Tue 19:00
    post({ postedAt: at('2026-12-04T00:00:00Z'), metrics: rate(6) }), // Thu 18:00
    post({ postedAt: at('2026-12-11T01:00:00Z'), metrics: rate(6) }) // Thu 19:00
  ]
  const morning = [
    post({ postedAt: at('2026-12-07T14:00:00Z'), metrics: rate(2) }), // Mon 8:00
    post({ postedAt: at('2026-12-02T14:00:00Z'), metrics: rate(2) }), // Wed 8:00
    post({ postedAt: at('2026-12-04T15:00:00Z'), metrics: rate(2) }) // Fri 9:00
  ]
  const midday = [
    post({ postedAt: at('2026-12-14T18:00:00Z'), metrics: rate(3) }), // Mon 12:00
    post({ postedAt: at('2026-12-09T18:00:00Z'), metrics: rate(3) }), // Wed 12:00
    post({ postedAt: at('2026-12-11T18:00:00Z'), metrics: rate(3) }) // Fri 12:00
  ]
  const all = [...evening, ...morning, ...midday]

  it('suggests the hour the clearly better part of the day went out, and its weekdays', () => {
    const time = bestPostingTime(all, rankPosts(all, NOW), zone)
    assert.ok(time)
    assert.equal(time.part.key, 'evening')
    assert.equal(time.part.posts, 4)
    assert.deepEqual([time.hour, time.minute], [18, 30])
    assert.deepEqual(time.days.map(d => d.day), [2, 4])
    assert.equal(describePostingTime(time), 'Tuesdays or Thursdays around 6:30 PM')
    assert.match(postingTimeBasis(time), /^Evening posts did 1\.98× the usual \(4 posts\); Tuesdays 1\.98× \(2\)/)
    // Monday 06:00 in Chicago: the next Tuesday evening.
    assert.equal(nextPostingSlot(time, NOW)?.toISOString(), '2026-12-23T00:30:00.000Z')
  })

  it('suggests nothing without enough posts, a clear lead, or enough posts in the lead', () => {
    const few = all.slice(0, 7)
    assert.equal(bestPostingTime(few, rankPosts(few, NOW), zone), null, 'under eight ranked posts')
    const even = all.map(p => ({ ...p, metrics: rate(3) }))
    assert.equal(bestPostingTime(even, rankPosts(even, NOW), zone), null, 'no part of the day leads')
    const twoEvening = [...evening.slice(0, 2), ...morning, ...midday]
    assert.equal(bestPostingTime(twoEvening, rankPosts(twoEvening, NOW), zone), null, 'two posts are not a pattern')
  })

  it('reads an unknown time zone as UTC, and writes the clock plainly', () => {
    const time = bestPostingTime(all, rankPosts(all, NOW), 'Not/AZone')
    assert.equal(time?.timeZone, 'UTC')
    assert.equal(formatClock(0, 0), '12 AM')
    assert.equal(formatClock(12, 30), '12:30 PM')
    assert.equal(formatClock(21, 0), '9 PM')
  })
})

describe('post performance: the weekly results email', () => {
  const week = (w: Partial<WeeklyIdentity>): WeeklyIdentity => ({
    accountId: 'a1',
    name: 'Northwind',
    published: [],
    best: null,
    needResults: 0,
    lessons: [],
    bestTimes: [],
    search: null,
    ...w
  })
  const busy = week({
    published: [
      { platform: 'linkedin', count: 3 },
      { platform: 'instagram', count: 1 }
    ],
    best: { hook: 'A retailer paid one invoice <three> times.', platform: 'linkedin', relative: 2.1, numbers: '2.4k\u00a0impressions' },
    lessons: [{ platform: 'linkedin', direction: 'do', lesson: 'Open on one concrete case.' }],
    bestTimes: [{ platform: 'linkedin', text: 'Tuesdays around 9 AM' }],
    search: { clicks: 34, impressions: 1200, top: { title: 'Freight audits', clicks: 20, impressions: 700 } },
    needResults: 1
  })

  it('writes one line per kind of news, in order', () => {
    assert.deepEqual(
      weeklyLines(busy).map(l => `${l.label}: ${l.text}`),
      [
        'Published: 3 LinkedIn posts and 1 Instagram post in the last seven days.',
        'Best recent post: “A retailer paid one invoice <three> times.” did 2.1× the usual on LinkedIn (2.4k impressions).',
        'Do more on LinkedIn: Open on one concrete case.',
        'Best time on LinkedIn: Tuesdays around 9 AM.',
        'Google search: 1.2k impressions and 34 clicks in the last seven days. Top blog: “Freight audits” (20 clicks).',
        'Waiting: 1 post out for two days or more has no results yet. Add them so the lessons can use them.'
      ]
    )
    assert.equal(weeklySubject([busy]), 'Your week: one post did 2.1× the usual')
  })

  it('stays quiet without news: a best time or posts waiting are not enough', () => {
    const quiet = week({ needResults: 4, bestTimes: [{ platform: 'linkedin', text: 'Any day around 9 AM' }] })
    assert.equal(identityHasNews(quiet), false)
    assert.equal(identityHasNews(week({ search: { clicks: 0, impressions: 0, top: null } })), false)
    assert.equal(identityHasNews(busy), true)
  })

  it('escapes what posts say, leaves out identities without news, and links to unsubscribe', () => {
    const email = weeklyResultsEmail({
      userName: 'Ayla Stone',
      identities: [busy, week({ name: 'Quiet Co' })],
      performanceUrl: 'https://app.test/performance',
      settingsUrl: 'https://app.test/settings/email',
      unsubscribeUrl: 'https://app.test/api/email/unsubscribe?token=abc'
    })
    assert.ok(email.html.includes('&lt;three&gt;'))
    assert.ok(!email.html.includes('<three>'))
    assert.ok(!email.html.includes('Quiet Co'))
    assert.ok(email.html.includes('Hi Ayla, here is how your posts did this week'))
    assert.ok(email.html.includes('href="https://app.test/api/email/unsubscribe?token=abc"'))
    assert.ok(email.text.includes('NORTHWIND\nPublished: 3 LinkedIn posts'))
  })

  it('goes out on Monday morning in the user’s zone', () => {
    // Monday 21 December 2026, 14:00 UTC: 08:00 in Chicago, 19:30 in Kolkata.
    const monday = new Date('2026-12-21T14:00:00Z')
    assert.equal(isWeeklySendTime(monday, 'America/Chicago'), true)
    assert.equal(isWeeklySendTime(monday, 'Asia/Kolkata'), true)
    assert.equal(isWeeklySendTime(monday, 'Asia/Tokyo'), false, 'already Monday 23:00 there')
    assert.equal(isWeeklySendTime(new Date('2026-12-21T13:00:00Z'), 'America/Chicago'), false, 'before 8 in the morning')
  })
})
