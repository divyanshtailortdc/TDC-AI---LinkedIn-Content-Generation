import assert from 'node:assert'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  recentCtasOf,
  renderIdeationHistoryBlock,
  resolvePreferences,
  type GenerationContext
} from '../src/lib/ai/context-blocks'
import { forFormat } from '../src/lib/ai/channel-context'
import { styleMixFor } from '../src/lib/ai/context'
import { buildGroundingCorpus } from '../src/lib/ai/pipeline/grounding-corpus'
import { buildFormatLintOptions } from '../src/lib/ai/pipeline/post-lint'
import { renderGoalSkills } from '../src/lib/ai/skills/goal-suggestions'
import { collectAllowedUrls } from '../src/lib/ai/skills/goal-suggestions/guard'
import * as goalPrompt from '../src/lib/ai/skills/goal-suggestions/prompt'
import { planIdeationGroups } from '../src/lib/ai/skills/ideation/groups'
import * as ideationPrompt from '../src/lib/ai/skills/ideation/prompt'
import { collectLinkSources } from '../src/lib/ai/skills/post-drafting/guard'
import * as variantPrompt from '../src/lib/ai/skills/variant-drafting/prompt'
import type { VariantDraft } from '../src/lib/ai/skills/variant-drafting/schema'
import { varietyLintOptions } from '../src/lib/ai/variety'
import { DEFAULT_FORMAT, FORMAT_IDS, FORMATS, type FormatId } from '../src/lib/formats'
import { objectivesFor } from '../src/lib/goal-objectives'
import { runLinter } from '../src/lib/lint/run-linter'
import type { Finding } from '../src/lib/research/web-search'
import type { ActiveSkill } from '../src/lib/skill-library'
import { goldenCases, goldenDrafts, NOW } from './fixtures/generation'

/**
 * Every platform other than LinkedIn, frozen: the prompts, plans and checks
 * the app gives X, Threads, Facebook, Instagram and YouTube, and the plans of
 * runs that cover several platforms. LinkedIn-only work (the LinkedIn Content
 * Intelligence phases) must leave every byte of these unchanged.
 * tests/linkedin-golden.test.ts freezes LinkedIn's own output; this file is
 * its counterpart for everything else.
 *
 * The expected text lives in tests/golden/platform-isolation. It has its own
 * switch, so recording LinkedIn's golden files again (UPDATE_GOLDEN=1) never
 * quietly records these too. To record them after a reviewed, deliberate
 * change to another platform (delete the folder first to drop files no
 * case records any more):
 *   UPDATE_ISOLATION_BASELINE=1 pnpm exec tsx --require ./tests/support/server-only-stub.cjs --test tests/platform-isolation-baseline.test.ts
 */

const here = dirname(fileURLToPath(import.meta.url))
const baselineDir = join(here, 'golden', 'platform-isolation')
const updating = process.env.UPDATE_ISOLATION_BASELINE === '1'
const checked = new Set<string>()

function matchesBaseline(name: string, actual: string) {
  checked.add(name)
  const file = join(baselineDir, name)
  if (updating) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, actual)
    return
  }
  if (!existsSync(file)) {
    throw new Error(
      `No baseline file ${name}. Record it with UPDATE_ISOLATION_BASELINE=1 (see the top of this file).`
    )
  }
  assert.strictEqual(actual, readFileSync(file, 'utf8'), `${name} changed`)
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** Sections of one prompt family in one file, so a diff shows which changed. */
const sections = (parts: Array<[string, string]>) =>
  parts.map(([title, text]) => `===== ${title} =====\n${text}\n`).join('\n')

/** A context whose identity drafts `formats` and said `settings` about its platforms. */
function withChannels(
  ctx: GenerationContext,
  formats: readonly string[],
  settings: Record<string, { audience?: string; tone?: string; style?: string }> = {},
  skills?: ActiveSkill[]
): GenerationContext {
  return {
    ...ctx,
    ...(skills ? { skills } : {}),
    prefs: resolvePreferences(
      {
        id: 'prefs',
        accountId: ctx.account.id,
        pillars: [],
        ideasPerRun: 5,
        postConstraints: { cta_required: ctx.prefs.constraints.cta_required },
        guardrails: null,
        enabledFormats: [...formats],
        channelSettings: settings,
        createdAt: NOW,
        updatedAt: NOW
      },
      ctx.voice
    )
  }
}

const VIDEO_FORMATS = FORMAT_IDS.filter(f => FORMATS[f].structure === 'script')

const cases = goldenCases()
const byName = (name: string) => {
  const found = cases.find(c => c.name === name)
  if (!found) throw new Error(`No golden case ${name}`)
  return found
}

const skills: ActiveSkill[] = [
  {
    id: 'skill-x',
    name: 'Short and dry on X',
    platforms: ['x'],
    contentTypes: ['ideas', 'post'],
    instructions: 'Keep every X post under two sentences. Never use the word "journey".'
  },
  {
    id: 'skill-all',
    name: 'Claims we can back',
    platforms: [],
    contentTypes: ['ideas', 'post', 'video'],
    instructions: 'Only name a saving we have a customer for. Mention the audit checklist at most once.'
  }
]

/**
 * Identities that between them reach the other platforms: one on X alone,
 * one on every casual and fun platform with its own settings, and one on
 * every format, LinkedIn included, with skills.
 */
const identities: Array<{
  name: string
  ctx: GenerationContext
  idea: ReturnType<typeof goldenCases>[number]['idea']
}> = [
  {
    name: 'x-only',
    ctx: withChannels(byName('minimal-person').ctx, ['x.post', 'x.thread']),
    idea: byName('minimal-person').idea
  },
  {
    name: 'casual-mix',
    ctx: withChannels(
      byName('body-link').ctx,
      [
        'threads.post',
        'facebook.post',
        'instagram.caption',
        'instagram.reel',
        'youtube.short',
        'facebook.reel'
      ],
      {
        instagram: { style: 'fun', audience: 'Agency owners scrolling at night' },
        facebook: { style: 'casual', tone: 'Warm and plain' },
        threads: { audience: 'Freelancers who just went full time' }
      }
    ),
    idea: byName('body-link').idea
  },
  {
    name: 'all-formats',
    ctx: withChannels(
      byName('full-company').ctx,
      FORMAT_IDS,
      {
        x: { audience: 'Freight founders', tone: 'Dry, a little blunt' },
        youtube: { style: 'professional' },
        linkedin: { audience: 'Logistics managers' }
      },
      skills
    ),
    idea: byName('full-company').idea
  }
]

const findings: Finding[] = [
  {
    url: 'https://research.example/report',
    title: 'Freight Billing Report 2026',
    snippet:
      'Roughly one in twenty invoices contained a duplicate charge, the report found after reviewing 40,000 freight bills.',
    provider: 'exa',
    publishedAt: '2026-09-20'
  },
  {
    url: 'https://news.example/accessorials',
    title: 'Accessorial fees climb again',
    snippet: 'Carriers raised detention and liftgate fees for the third quarter in a row.',
    provider: 'tavily',
    publishedAt: '2026-05-02'
  }
]

const previousDraft = (formatId: FormatId): VariantDraft => ({
  hook: 'Previous hook',
  body: formatId === 'x.thread' ? 'First post\n\n---\n\nSecond post' : 'Previous body',
  cta: 'Previous ask?',
  hashtags: [],
  alternateHooks: ['A', 'B'],
  payload: null,
  selfScores: {
    hookStrength: 7,
    onBrand: 7,
    clarity: 7,
    evidenceGrounding: 7,
    originality: 7
  } as VariantDraft['selfScores'],
  selfFlags: []
})

const videoPayload = {
  caption: 'What closed should mean. Our checklist is in the comments.',
  title: 'Duplicate charges in 30 seconds',
  shots: [
    { show: 'A stack of invoices', onScreenText: '1 in 20' },
    { show: 'One invoice circled in red' }
  ]
}

/** The drafts the LinkedIn golden checks, plus a thread, with a video's payload where a format has one. */
function draftsFor(formatId: FormatId) {
  const video = FORMATS[formatId].structure === 'script'
  return [
    ...goldenDrafts(),
    {
      name: 'thread',
      draft: {
        hook: 'Rates get the meetings — duplicates get the money.',
        body: 'It is not about the rate. It is about the fees nobody owns.\n\n---\n\nWe found 45% savings. In fact, it changes everything.\n\n---\n\nRead more: https://unknown.example/post',
        cta: 'Thoughts?',
        firstComment: null,
        hashtags: ['freight']
      }
    },
    {
      // Trips the shared writing checks at once: banned words, AI tells,
      // contrast frames, em dashes, research narration, unsourced news,
      // unsupported figures, an invented story, bait and too many hashtags.
      name: 'ai-tells',
      draft: {
        hook: "Let's dive in: the truth? 🚀 We LEVERAGE synergy to unlock savings!!!",
        body: "Here's why:\n\nIt's not about rates — it's about fees. It isn't the carrier — it's the process. Not effort, but focus.\n\nNo spreadsheets. No guesswork. No surprises.\n\nWe saw only a search snippet of the report, but this changes everything. Let that sink in.\n\nYesterday the regulator announced new billing rules, and 73% of shippers overpaid by $2.4M — a true game-changer. Our new FreightBot AI will delve deeper and revolutionize billing.\n\nI remember the night our CFO cried over a duplicate invoice.",
        cta: 'Comment AUDIT below and tag a friend!',
        firstComment: null,
        hashtags: ['freight', 'logistics', 'ai', 'growth', 'saas', 'b2b', 'ops', 'finance']
      }
    }
  ].map(({ name, draft }) => ({
    name,
    draft: video ? { ...draft, payload: videoPayload } : draft
  }))
}

describe('other platforms are unchanged by LinkedIn-only work', () => {
  for (const { name, ctx, idea } of identities) {
    // Video scripts (Reels, Shorts) are never turned on in Preferences, so
    // resolveChannels drops them; drafting still writes and rewrites them
    // (drafting-run.ts), so identities on those platforms check them too.
    const enabled = [
      ...ctx.prefs.channels.enabledFormats.filter(f => f !== DEFAULT_FORMAT),
      ...(name === 'x-only' ? [] : VIDEO_FORMATS)
    ]

    describe(`${name}: variant drafting`, () => {
      for (const formatId of enabled) {
        it(`${formatId} prompts`, () => {
          const siblings = ['One in twenty freight invoices bills you twice.']
          const approved = [{ formatId: DEFAULT_FORMAT, text: 'An approved sibling post.' }]
          matchesBaseline(
            `${name}/variant/${formatId}.txt`,
            sections([
              [
                'shared instructions',
                variantPrompt.buildSharedInstructions(ctx, variantPrompt.styleOfFormat(ctx, formatId))
              ],
              ['idea block', variantPrompt.buildIdeaBlock(idea)],
              ['format prompt', variantPrompt.buildFormatPrompt(ctx, formatId, [], [], undefined, { idea })],
              [
                'format prompt, siblings and image',
                variantPrompt.buildFormatPrompt(
                  ctx,
                  formatId,
                  siblings,
                  approved,
                  { format: 'image', mayChooseCarousel: true },
                  { idea }
                )
              ],
              [
                'format prompt, no variety',
                variantPrompt.buildFormatPrompt(ctx, formatId, [], [], { format: 'text' }, { idea, variety: false })
              ],
              [
                'regenerate prompt, fresh take',
                variantPrompt.buildRegeneratePrompt(
                  ctx,
                  formatId,
                  previousDraft(formatId),
                  null,
                  siblings,
                  [],
                  undefined,
                  idea
                )
              ],
              [
                'regenerate prompt, with instruction',
                variantPrompt.buildRegeneratePrompt(
                  ctx,
                  formatId,
                  previousDraft(formatId),
                  'Make the opening shorter and drop the statistic.',
                  [],
                  approved,
                  undefined,
                  idea
                )
              ],
              [
                'revision prompt',
                variantPrompt.buildRevisionPrompt(
                  ctx,
                  formatId,
                  previousDraft(formatId),
                  ['Post is 600 characters, over the 500 character limit. Trim 100.'],
                  siblings,
                  [],
                  undefined,
                  idea
                )
              ]
            ])
          )
        })
      }
    })

    describe(`${name}: shared checks`, () => {
      for (const formatId of enabled) {
        for (const { name: draftName, draft } of draftsFor(formatId)) {
          it(`${formatId} on the ${draftName} draft`, () => {
            const formatCtx = forFormat(ctx, formatId)
            const findingsOut = runLinter({
              ...buildFormatLintOptions(ctx, formatId, idea, draft),
              linkSources: collectLinkSources(formatCtx, idea),
              recentCtas: recentCtasOf(formatCtx),
              ...varietyLintOptions(formatCtx, FORMATS[formatId].platform, { ideaId: idea.id })
            })
            matchesBaseline(`${name}/lint/${formatId}.${draftName}.json`, json(findingsOut))
          })
        }
      }
    })

    describe(`${name}: ideation`, () => {
      const runChannels: Array<[string, string | null]> = [['all', null]]
      if (name === 'all-formats') runChannels.push(['x', 'x'], ['instagram', 'instagram'])

      for (const [label, runChannel] of runChannels) {
        it(`run for ${label}`, () => {
          const channels = ideationPrompt.ideationChannels(ctx.prefs.channels.enabledFormats, runChannel)
          // Only runs that plan for more than LinkedIn are frozen here.
          assert.ok(channels, `${name}/${label} should plan for more than LinkedIn`)
          const style = ideationPrompt.ideationStyle(ctx, channels)
          const corpus = buildGroundingCorpus(ctx, findings, [], NOW)
          const assignedGoals = ['G1', 'G1', 'G2', 'G1', 'G2', 'G1']
          const input = {
            corpus,
            history: renderIdeationHistoryBlock(ctx, 'run'),
            candidateCount: assignedGoals.length,
            assignedGoals,
            hookMaxChars: ctx.prefs.constraints.hook_max_chars,
            today: NOW,
            channels,
            style
          }
          const groups = planIdeationGroups({
            candidateCount: input.candidateCount,
            assignedGoals,
            style,
            maxParts: 2,
            seed: 7
          })
          matchesBaseline(
            `${name}/ideation/${label}.txt`,
            sections([
              ['channels', json(channels)],
              ['platforms', json(ideationPrompt.runPlatforms(ctx, channels))],
              ['style', style],
              ['instructions', ideationPrompt.buildInstructions(ctx, channels)],
              ['prompt', ideationPrompt.buildPrompt(input)],
              ...groups.flatMap(
                (g): Array<[string, string]> =>
                  ideationPrompt.buildGroupPrompt(input, g).map(
                    (text, i): [string, string] => [`group ${g.index + 1}/${g.parts}, block ${i + 1}`, text]
                  )
              )
            ])
          )
        })
      }
    })

    describe(`${name}: goal suggestions`, () => {
      it('instructions and prompt', () => {
        // Built exactly as suggestGoals builds them.
        const allowedUrls = collectAllowedUrls({
          websiteUrl: ctx.account.websiteUrl,
          bio: ctx.account.bio,
          offerings: ctx.offerings
        })
        const style = styleMixFor(ctx)
        const objectives = objectivesFor(style)
        matchesBaseline(
          `${name}/goal-suggestions.txt`,
          sections([
            ['style', style],
            ['objectives', json(objectives)],
            ['instructions', goalPrompt.INSTRUCTIONS],
            [
              'prompt',
              goalPrompt.buildPrompt({
                profile: goalPrompt.goalProfile(ctx),
                existingGoals: ctx.goals.map(g => g.title.trim()).filter(Boolean),
                allowedUrls: [...allowedUrls.values()],
                objectives,
                style,
                learned: goalPrompt.profileShowsPosts(ctx),
                skills: renderGoalSkills(ctx)
              })
            ]
          ])
        )
      })
    })
  }

  // Last: a baseline file no test checks any more means a case silently
  // stopped being covered; record again on purpose to drop it.
  it('every recorded baseline is still checked', () => {
    if (updating || !existsSync(baselineDir)) return
    const recorded: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry)
        if (statSync(path).isDirectory()) walk(path)
        else recorded.push(relative(baselineDir, path))
      }
    }
    walk(baselineDir)
    const orphaned = recorded.filter(f => !checked.has(f)).sort()
    assert.deepStrictEqual(orphaned, [], 'baseline files that no test checks')
  })
})
