import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  buildEvaluationPrompt,
  evaluationProblemsFor,
  type PostQualityEvaluation
} from '../src/lib/ai/skills/media-post/evaluate'
import {
  buildInstructions,
  buildScenesStrategyPrompt,
  buildUnderstandPrompt,
  buildWritePrompt,
  renderAnalysis
} from '../src/lib/ai/skills/media-post/prompt'
import { retrieveVideoKnowledge } from '../src/lib/ai/skills/media-post/research'
import type { MediaAnalysis } from '../src/lib/ai/skills/media-post/schema'
import {
  clearUploadAnalysisCache,
  getMemoryCacheEntry,
  hashNotes,
  setMemoryCacheEntry
} from '../src/lib/media-upload/cache'
import {
  publicationContentOf,
  toStructuredMediaPost,
  type MediaPostDraft
} from '../src/lib/media-upload/drafts'
import {
  findSceneCuts,
  pickSceneFrameTimes
} from '../src/lib/media-upload/inspect'
import { resolveTranscriptionModels } from '../src/lib/media-upload/transcribe'
import {
  isAnthropicModel,
  isTranscriptionCapableModel,
  isVisionCapableModel
} from '../src/lib/models'
import { goldenCases } from './fixtures/generation'

describe('multimodal model routing & capability checks', () => {
  it('verifies vision capability across Anthropic, OpenAI, and Google gateway models', () => {
    assert.strictEqual(isVisionCapableModel('claude-sonnet-5-5'), true)
    assert.strictEqual(isVisionCapableModel('anthropic/claude-sonnet-4.6'), true)
    assert.strictEqual(isVisionCapableModel('google/gemini-2.5-flash'), true)
    assert.strictEqual(isVisionCapableModel('openai/gpt-4o'), true)
    assert.strictEqual(isVisionCapableModel('meta/llama-4-maverick'), true)

    assert.strictEqual(isVisionCapableModel('deepseek/deepseek-r1'), false)
    assert.strictEqual(isVisionCapableModel('openai/text-embedding-3-small'), false)
    assert.strictEqual(isVisionCapableModel('openai/gpt-4o-mini-transcribe'), false)
    assert.strictEqual(isVisionCapableModel(''), false)
  })

  it('verifies audio transcription models and Anthropic detection', () => {
    assert.strictEqual(
      isTranscriptionCapableModel('openai/gpt-4o-mini-transcribe'),
      true
    )
    assert.strictEqual(isTranscriptionCapableModel('openai/whisper-1'), true)
    assert.strictEqual(
      isTranscriptionCapableModel('google/gemini-3.5-transcribe'),
      true
    )
    assert.strictEqual(isTranscriptionCapableModel('claude-sonnet-5-5'), false)

    assert.strictEqual(isAnthropicModel('claude-sonnet-5-5'), true)
    assert.strictEqual(isAnthropicModel('anthropic/claude-sonnet-5-5'), true)
    assert.strictEqual(isAnthropicModel('google/gemini-2.5-flash'), false)
    assert.strictEqual(isAnthropicModel('openai/gpt-4o'), false)

    const { primary, fallback } = resolveTranscriptionModels()
    assert.ok(isTranscriptionCapableModel(primary))
    if (fallback) {
      assert.notStrictEqual(fallback, primary)
      assert.ok(isTranscriptionCapableModel(fallback))
    }
  })
})

describe('scene-based + hold-based frame sampling', () => {
  it('detects sharp scene cuts and debounces close transitions', () => {
    // 4 fps: 10 seconds = 40 samples (39 motion entries)
    const motion = new Array(39).fill(2)
    motion[8] = 28 // cut around 2.25s
    motion[9] = 19 // still part of same transition -> debounced
    motion[24] = 35 // cut around 6.25s
    const cuts = findSceneCuts(motion, 4)
    assert.deepStrictEqual(cuts, [2.25, 6.25])
  })

  it('samples representative frames across dynamic scenes even without static holds', () => {
    const times = pickSceneFrameTimes(20, [], [4.5, 10.0, 15.5], 8)
    assert.strictEqual(times.length, 8)
    assert.ok(times.some(t => t > 0 && t < 4.5))
    assert.ok(times.some(t => t > 4.5 && t < 10.0))
    assert.ok(times.some(t => t > 10.0 && t < 15.5))
    assert.ok(times.some(t => t > 15.5 && t < 20))
    assert.deepStrictEqual(
      [...times].sort((a, b) => a - b),
      times
    )
  })
})

describe('upload analysis cache isolation', () => {
  it('caches intermediate artifacts per accountId and uploadId without cross-account leakage', async () => {
    const uploadId = 'vid-123.mp4'
    const notesKey = hashNotes('Launch day demo')
    setMemoryCacheEntry('acct-a', uploadId, {
      artifacts: {
        width: 1920,
        height: 1080,
        durationSeconds: 45,
        byteSize: 1024,
        hasAudio: true,
        frameTimes: [2, 10, 20],
        transcript: 'Hello from account A',
        transcriptNote: ''
      },
      notesKey
    })

    assert.strictEqual(
      getMemoryCacheEntry('acct-a', uploadId)?.artifacts?.transcript,
      'Hello from account A'
    )
    assert.strictEqual(getMemoryCacheEntry('acct-b', uploadId), null)

    await clearUploadAnalysisCache('acct-a', uploadId, 'local-no-bucket')
    assert.strictEqual(getMemoryCacheEntry('acct-a', uploadId), null)
  })
})

describe('structured output formatting', () => {
  it('builds publication-ready content and all required structured fields', () => {
    const draft: MediaPostDraft = {
      platform: 'linkedin',
      formatId: 'linkedin.post',
      hook: 'Most post-purchase traffic leaks to carrier sites.',
      body: 'Keeping buyers on your own tracking page turns a support check into a repeat-order touchpoint.',
      cta: 'Where do your buyers land when they check parcel status?',
      hashtags: ['Ecommerce', 'CustomerExperience', '#OrderTracking'],
      firstComment: '',
      title: '',
      altText: ''
    }

    const structured = toStructuredMediaPost(draft, {
      summary: 'Branded order tracking walkthrough.',
      contentAngle: 'Turn tracking checks into owned retention moments.',
      keyBenefits: [
        'Keep shoppers on your brand domain',
        'Preview mobile layout before publishing'
      ]
    })

    assert.strictEqual(structured.platform, 'linkedin')
    assert.strictEqual(structured.hook, draft.hook)
    assert.strictEqual(structured.callToAction, draft.cta)
    assert.strictEqual(structured.summary, 'Branded order tracking walkthrough.')
    assert.strictEqual(
      structured.contentAngle,
      'Turn tracking checks into owned retention moments.'
    )
    assert.strictEqual(structured.keyBenefits.length, 2)
    assert.ok(structured.content.includes(draft.hook))
    assert.ok(structured.content.includes(draft.body))
    assert.ok(structured.content.includes(draft.cta))
    assert.ok(
      structured.content.includes('#Ecommerce #CustomerExperience #OrderTracking')
    )
    assert.strictEqual(structured.content, publicationContentOf(draft))
  })
})

describe('knowledge base integration, 5 video archetypes, and quality evaluation', () => {
  const { ctx } = goldenCases()[0]!

  it('includes Knowledge Base overview in instructions and retrieves KB fallback excerpts', async () => {
    const enrichedCtx = {
      ...ctx,
      knowledgeDocs: [
        {
          id: 'kb-1',
          accountId: ctx.account.id,
          sourceId: 'src-1',
          title: 'Post-Purchase Playbook',
          sourceUrl: 'https://example.com/playbook',
          summary: 'Owned tracking pages reduce WISMO tickets by giving buyers clear delivery milestones.',
          keyClaims: ['Branded tracking keeps repeat buyers engaged after checkout'],
          pageType: 'guide',
          status: 'active',
          publishedAt: null,
          modifiedAt: null,
          createdAt: new Date(),
          updatedAt: new Date()
        } as unknown as (typeof ctx.knowledgeDocs)[number]
      ]
    }

    const instructions = buildInstructions(enrichedCtx)
    assert.ok(instructions.includes('BRAND KNOWLEDGE BASE'))
    assert.ok(instructions.includes('Post-Purchase Playbook'))

    const kbNotes = await retrieveVideoKnowledge(enrichedCtx, {
      analysis: {
        summary: 'Order tracking walkthrough',
        details: [],
        visibleText: [],
        mood: 'clean',
        uncertain: [],
        spoken: { intent: '', ideas: [], takeaways: [] },
        message: {
          kind: 'product',
          subject: 'Branded order tracking',
          problem: 'WISMO support tickets',
          audience: 'Merchants',
          industry: 'ecommerce',
          stakes: 'Buyers sent to carrier pages stop engaging with the store.',
          value: 'Keep buyers on store',
          features: [],
          impact: [],
          scaffolding: [],
          postStyle: 'showcase'
        }
      },
      notes: '',
      searchTopics: ['order tracking', 'ecommerce']
    })
    assert.strictEqual(kbNotes.length, 1)
    assert.strictEqual(kbNotes[0]!.title, 'Post-Purchase Playbook')
  })

  it('supports minimal-dialogue visual videos, talking-head, educational, promo, and product demos in prompts', () => {
    const silentVideo = {
      media: {
        kind: 'video' as const,
        width: 1080,
        height: 1920,
        durationSeconds: 18,
        hasAudio: false,
        frameTimes: [1, 4, 8, 12, 16],
        transcript: '',
        transcriptNote: 'No speech was heard in the video.'
      },
      notes: 'Packing ceramic mugs in our workshop.'
    }
    const silentVisualPrompt = buildUnderstandPrompt(silentVideo)
    assert.ok(silentVisualPrompt.includes('Leave "spoken" empty'))
    // The scenes and strategy are asked for in a call of their own, on the
    // same frames: one schema holding both was too large to compile.
    const scenesPrompt = buildScenesStrategyPrompt(silentVideo)
    assert.ok(scenesPrompt.includes('Packing ceramic mugs in our workshop.'))
    assert.ok(scenesPrompt.includes('visualInsights'))
    assert.ok(scenesPrompt.includes('visual_story'))
    assert.ok(scenesPrompt.includes('strategy'))
    assert.ok(!silentVisualPrompt.includes('"strategy"'))

    const visualAnalysis: MediaAnalysis = {
      summary: 'A behind-the-scenes look at hand-wrapping ceramic mugs for shipping.',
      details: ['Artisan hands wrapping stoneware', 'Stamped kraft box'],
      visibleText: ['Handmade in small batches'],
      mood: 'Warm, tactile craft',
      uncertain: [],
      spoken: { intent: '', ideas: [], takeaways: [] },
      visualInsights: {
        videoFormat: 'visual_story',
        scenes: [
          {
            frames: [1, 2],
            setting: 'Sunlit pottery studio table',
            subjects: ['Ceramic mug', 'Linen cloth'],
            actions: ['Inspecting glaze finish before wrapping'],
            visualText: []
          },
          {
            frames: [3, 4, 5],
            setting: 'Packing station',
            subjects: ['Kraft box', 'Custom stamp'],
            actions: ['Wrapping in honeycomb paper and sealing box'],
            visualText: ['Handmade in small batches']
          }
        ],
        visualTakeaways: [
          'Every piece is checked by hand and packed plastic-free before leaving the studio'
        ]
      },
      strategy: {
        coreMessage: 'Care in fulfillment reflects care in craft.',
        objective: 'Build trust with buyers who value handmade quality.',
        painPoints: ['Fear of fragile handmade goods arriving damaged'],
        keyInsights: ['Unboxing confidence starts at the packing bench'],
        keyBenefits: ['Plastic-free protective packaging', 'Hand-inspected finish'],
        recommendedAngles: [
          {
            angle: 'Why packaging is part of the product promise',
            targetAudience: 'Design-conscious homeware shoppers',
            whyItWorks: 'Connects studio craft to safe delivery without narration.'
          }
        ]
      },
      message: {
        kind: 'moment',
        subject: 'Studio fulfillment craft',
        problem: 'Fragile goods breaking in transit',
        audience: 'Homeware buyers',
        industry: 'homeware',
        stakes: 'Damaged shipments erode trust in handmade craft.',
        value: 'Careful studio packing protects handmade pieces.',
        features: [],
        impact: [],
        scaffolding: [],
        postStyle: 'story'
      }
    }

    const rendered = renderAnalysis(visualAnalysis)
    assert.ok(rendered.includes('Video format: visual_story'))
    assert.ok(rendered.includes('Wrapping in honeycomb paper'))
    assert.ok(rendered.includes('Core message: Care in fulfillment reflects care in craft.'))

    const writePrompt = buildWritePrompt(ctx, {
      analysis: visualAnalysis,
      targets: [
        { platform: 'linkedin', formatId: 'linkedin.post' },
        { platform: 'instagram', formatId: 'instagram.caption' },
        { platform: 'facebook', formatId: 'facebook.post' }
      ],
      notes: ''
    })
    assert.ok(writePrompt.includes('GENERATION WORKFLOW'))
    assert.ok(writePrompt.includes('PLATFORM: linkedin'))
    assert.ok(writePrompt.includes('PLATFORM: instagram'))
    assert.ok(writePrompt.includes('PLATFORM: facebook'))
  })

  it('evaluates semantic quality across all 7 dimensions and only flags weak drafts', () => {
    const strong: PostQualityEvaluation = {
      platform: 'linkedin',
      overallScore: 88,
      scores: {
        videoRelevance: 92,
        hookStrength: 86,
        audienceRelevance: 88,
        writingQuality: 89,
        brandVoiceConsistency: 87,
        clarityAndEngagement: 86,
        ctaRelevance: 85
      },
      verdict: 'pass',
      issues: [],
      revisionGuidance: ''
    }
    assert.deepStrictEqual(evaluationProblemsFor(strong), [])

    const weak: PostQualityEvaluation = {
      platform: 'instagram',
      overallScore: 62,
      scores: {
        videoRelevance: 80,
        hookStrength: 52,
        audienceRelevance: 64,
        writingQuality: 60,
        brandVoiceConsistency: 72,
        clarityAndEngagement: 65,
        ctaRelevance: 58
      },
      verdict: 'revise',
      issues: ['Hook opens like a generic video summary.'],
      revisionGuidance: 'Lead with the buyer frustration instead of summarizing.'
    }
    const problems = evaluationProblemsFor(weak)
    assert.ok(problems.some(p => p.includes('Hook opens like a generic video summary.')))
    assert.ok(problems.some(p => p.includes('Hook strength & originality (52/100)')))
    assert.ok(problems.some(p => p.includes('CTA relevance (58/100)')))

    const evalPrompt = buildEvaluationPrompt({
      ctx,
      kind: 'video',
      analysis: {
        summary: 'Demo',
        details: [],
        visibleText: [],
        mood: 'clean',
        uncertain: [],
        spoken: { intent: '', ideas: [], takeaways: [] },
        message: {
          kind: 'product',
          subject: 'Demo',
          problem: '',
          audience: '',
          industry: '',
          stakes: '',
          value: '',
          features: [],
          impact: [],
          scaffolding: [],
          postStyle: 'story'
        }
      },
      notes: '',
      drafts: [
        {
          platform: 'linkedin',
          formatId: 'linkedin.post',
          hook: 'Test hook',
          body: 'Test body',
          cta: 'Test cta?',
          hashtags: ['Test'],
          firstComment: '',
          title: '',
          altText: ''
        }
      ]
    })
    assert.ok(evalPrompt.includes('GENERATED POSTS TO EVALUATE'))
    assert.ok(evalPrompt.includes('Test hook'))
  })
})
