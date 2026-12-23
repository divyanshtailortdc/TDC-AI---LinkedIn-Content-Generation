import { createAnthropic } from '@ai-sdk/anthropic'
import { createGateway, type EmbeddingModel, type LanguageModel } from 'ai'
import { env } from '~/env'
import {
  defaultModel,
  fastModel,
  isAnthropicModel,
  isVisionCapableModel,
  learningModel,
  mediaPostModel,
  mediaReviewModel,
  videoVisionModel
} from './models'

export {
  defaultModel,
  fastModel,
  mediaPostModel,
  mediaReviewModel,
  videoVisionModel
}

export const hasAIGateway = Boolean(
  env.AI_GATEWAY_API_KEY && env.AI_GATEWAY_API_KEY.trim().length > 0
)

export const hasAnthropicKey = Boolean(
  env.ANTHROPIC_API_KEY && env.ANTHROPIC_API_KEY.trim().length > 0
)

export const isAICapable = hasAIGateway || hasAnthropicKey

export const gatewayClient = hasAIGateway
  ? createGateway({ apiKey: env.AI_GATEWAY_API_KEY })
  : null

export const anthropicClient = hasAnthropicKey
  ? createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })
  : null

/** The gateway namespaces models by provider; the direct client does not. */
function toGatewayModelId(modelId: string): string {
  return modelId.includes('/') ? modelId : `anthropic/${modelId}`
}

export type AIStage =
  | 'ideation'
  | 'drafting'
  | 'media_brief'
  | 'media_review'
  | 'voice_analysis'
  | 'identity_setup'
  | 'extraction'
  | 'research'
  | 'goal_review'
  | 'profile_analysis'
  | 'reference_ideation'
  | 'file_ideation'
  | 'blog_planning'
  | 'blog_drafting'
  | 'blog_editing'
  | 'post_editing'
  | 'blog_verification'
  | 'blog_search_phrases'
  | 'blog_picture_text'
  | 'video_look'
  | 'media_vision'
  | 'media_post'
  | 'media_post_review'
  | 'blog_video'
  | 'selection'
  | 'assistant'
  | 'assistant_summary'
  | 'learning'
  | 'performance'

/**
 * Effort is the first quality/cost lever. Ideation and drafting carry the
 * output quality, so they run high; extraction is mechanical.
 */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * Only the provider options this pipeline sets. The provider's full option type
 * includes non-JSON-serializable members that `providerOptions` rejects.
 */
export type StageProviderOptions = {
  anthropic: {
    thinking?: { type: 'adaptive' }
    effort?: Effort
    structuredOutputMode?: 'outputFormat' | 'jsonTool' | 'auto'
  }
}

const STAGE_SETTINGS: Record<AIStage, { model: string; effort: Effort }> = {
  ideation: { model: defaultModel, effort: 'high' },
  drafting: { model: defaultModel, effort: 'high' },
  media_brief: { model: defaultModel, effort: 'medium' },
  // Looks at a generated image for misspelt text, drawn logos and drift from
  // the brief: careful reading, little reasoning.
  media_review: { model: defaultModel, effort: 'low' },
  voice_analysis: { model: defaultModel, effort: 'medium' },
  // Interactive: the user waits on this, so it trades depth for speed.
  identity_setup: { model: defaultModel, effort: 'low' },
  // Facts out of a knowledge document or a newsletter email: mechanical.
  extraction: { model: fastModel, effort: 'low' },
  // Short mechanical choices while the user waits: the name an identity's
  // description is about, which of its site's pages to read, the searches
  // that find newsletters for it. Each answer is checked in code (a name
  // must be in the text, a page one of those offered), and a call that fails
  // outright is made again on the default model (runSkill). Which search
  // results are the identity's own profiles stays with identity_setup: a
  // same-named company's page picked there would be saved as the identity's.
  selection: { model: fastModel, effort: 'low' },
  // The research agent: several short steps choosing searches and pages.
  research: { model: defaultModel, effort: 'medium' },
  // Judges each idea against its goal, and on originality, trends, brand fit
  // and engagement: reading and judgment, little reasoning.
  goal_review: { model: defaultModel, effort: 'low' },
  // Reads an account's public posts (and a few thumbnails) for how it posts
  // on a platform: careful reading, once per profile link.
  profile_analysis: { model: defaultModel, effort: 'medium' },
  // Turns a post someone shared into an idea for a post like it: reading
  // and judgment, while the user waits on the dialog.
  reference_ideation: { model: defaultModel, effort: 'medium' },
  // Reads a PDF or an image the user attached in Robin for ideas whose
  // facts are quoted from it (skills/file-ideation): careful reading and
  // judgment, while the user waits in the chat.
  file_ideation: { model: defaultModel, effort: 'medium' },
  // Deciding a blog's angle, structure, claims and sources before any prose.
  // Measured 2026-11-25 on a medium blog: Sonnet 5.5 plans in ~33 s at
  // medium; Opus 5.5 took 85 s and high effort 88 s, too slow beside
  // research under the 300 s function limit (see blog-run.ts).
  blog_planning: { model: defaultModel, effort: 'medium' },
  // A whole blog or article in one structured call from its plan. Medium
  // effort: ~34 s for a medium blog; at high effort a complete piece took
  // 130-150 s and two of six live runs ran out of time (2026-11-25). The
  // depth comes from the plan made first.
  blog_drafting: { model: defaultModel, effort: 'medium' },
  // Rewriting a section, or the sentences a check failed, while the piece
  // keeps its voice.
  blog_editing: { model: defaultModel, effort: 'medium' },
  // The last edit of a post written from picked versions (skills/merge-edit):
  // cutting sentences that say again what another said, while the user
  // waits. Reading and judgment, little writing.
  post_editing: { model: defaultModel, effort: 'low' },
  // Reading whether each cited source says what its sentence claims:
  // careful reading, little reasoning.
  blog_verification: { model: defaultModel, effort: 'low' },
  // Two or three short search phrases for a topic briefed without a keyword,
  // so "People also ask" is read for what readers type, not for a sentence.
  // Runs beside research; a few seconds.
  blog_search_phrases: { model: fastModel, effort: 'low' },
  // Alt text, a caption and a description for a picture the author uploaded
  // for a blog: careful looking, little reasoning. The default model, as for
  // media_review: Haiku was rejected for reading images (2026-11-27).
  blog_picture_text: { model: defaultModel, effort: 'low' },
  // Looks at a few of an account's post images and their analysis to set a
  // Reel's or Short's look: once per platform, reading more than reasoning.
  video_look: { model: defaultModel, effort: 'low' },
  // Multimodal visual + transcript video understanding (keyframes, actions, OCR, strategy).
  media_vision: { model: videoVisionModel, effort: 'medium' },
  // Looks at an image or a video's frames/understanding and writes a
  // post for each platform picked, while the user waits: careful looking
  // and writing in the author's voice, kept quick.
  media_post: { model: mediaPostModel, effort: 'medium' },
  // Quality evaluation stage for generated media posts (video relevance, hook,
  // audience, writing quality, brand voice, clarity, CTA).
  media_post_review: { model: mediaReviewModel, effort: 'low' },
  // Watches a video's frames and reads its transcript for a blog to be
  // written from, while the user waits: careful reading, little reasoning.
  blog_video: { model: defaultModel, effort: 'low' },
  // Robin, the content assistant (src/lib/assistant/agent.ts): follows the
  // steps of a skill, calls the app's own pipeline and answers from search
  // results while the user waits, so it trades depth for speed, as
  // identity_setup does. The posts themselves are written by their stages.
  assistant: { model: defaultModel, effort: 'low' },
  // Folds the older part of a long Robin chat into short notes it reads
  // instead (src/lib/assistant/summary.ts): reading and condensing, once
  // every few dozen messages, after the reply has been sent.
  assistant_summary: { model: fastModel, effort: 'low' },
  // Reads a batch of an author's edits, rewrite requests and verdicts and
  // proposes writing preferences (src/lib/learning/distill.ts): judging
  // what is general and what was about one piece, on a few thousand tokens,
  // a few times a day per identity at most. What is followed is decided in
  // code, so a weak answer cannot make a rule on its own.
  learning: { model: learningModel, effort: 'low' },
  // Compares an identity's best and weakest posts on a platform and says
  // what sets them apart (src/lib/performance/learn.ts): judgment over a
  // dozen posts, at most once a day per platform, only when results changed.
  // The default model: a wrong lesson steers every later post. Which lessons
  // stand is checked in code against the ranking.
  performance: { model: defaultModel, effort: 'low' }
}

/** The model and effort a stage runs at. */
export function getStageSettings(stage: AIStage): {
  model: string
  effort: Effort
} {
  return STAGE_SETTINGS[stage]
}

export interface LanguageModelHandle {
  model: LanguageModel
  providerName: string
  modelId: string
  providerOptions?: StageProviderOptions
}

const VISION_STAGES = new Set<AIStage>([
  'media_vision',
  'media_review',
  'blog_picture_text',
  'video_look',
  'blog_video',
  'profile_analysis'
])

/**
 * Returns an active model for a pipeline stage, or null when no key is set.
 * Callers must handle null rather than assuming AI is available.
 */
export function getLanguageModel(
  stage: AIStage = 'drafting',
  overrideModelId?: string
): LanguageModelHandle | null {
  const settings = STAGE_SETTINGS[stage]
  const modelId = overrideModelId || settings.model

  if (VISION_STAGES.has(stage) && !isVisionCapableModel(modelId)) {
    throw new Error(
      `Configured model "${modelId}" for stage "${stage}" does not support image/vision inputs.`
    )
  }

  // Haiku 4.5 predates adaptive thinking and rejects `effort`; Haiku 5.5
  // takes both. Non-Anthropic gateway models must not receive Anthropic options.
  const anthropicTarget = isAnthropicModel(modelId)
  const supportsAdaptiveThinking = anthropicTarget && !/haiku-4/.test(modelId)

  const anthropicProviderOptions: StageProviderOptions = {
    anthropic: {
      // Pin native structured output. Under 'auto' the provider sometimes falls
      // back to a tool call and returns the object wrapped in `{parameters:{...}}`,
      // which then fails schema validation.
      structuredOutputMode: 'outputFormat',
      ...(supportsAdaptiveThinking
        ? { thinking: { type: 'adaptive' as const }, effort: settings.effort }
        : {})
    }
  }

  if (gatewayClient) {
    const gatewayId = toGatewayModelId(modelId)
    return {
      model: gatewayClient(gatewayId),
      providerName: 'Vercel AI Gateway',
      modelId: gatewayId,
      ...(anthropicTarget ? { providerOptions: anthropicProviderOptions } : {})
    }
  }

  if (anthropicClient) {
    const directModelId = anthropicTarget
      ? modelId.replace(/^anthropic\//, '')
      : defaultModel.replace(/^anthropic\//, '')
    return {
      model: anthropicClient(directModelId),
      providerName: 'Anthropic Direct',
      modelId: directModelId,
      providerOptions: anthropicProviderOptions
    }
  }

  return null
}

/**
 * Knowledge-base embeddings. Anthropic has no embedding endpoint, so this is
 * only reachable through the gateway. Changing the model means changing
 * `EMBEDDING_DIMENSIONS` in the schema and re-embedding every document.
 */
export const EMBEDDING_MODEL_ID = 'openai/text-embedding-3-small'

export interface EmbeddingModelHandle {
  model: EmbeddingModel
  modelId: string
}

/** Returns the embedding model, or null when no gateway key is set. */
export function getEmbeddingModel(): EmbeddingModelHandle | null {
  if (!gatewayClient) return null
  return {
    model: gatewayClient.embeddingModel(EMBEDDING_MODEL_ID),
    modelId: EMBEDDING_MODEL_ID
  }
}

export interface RerankModelHandle {
  model: ReturnType<NonNullable<typeof gatewayClient>['rerankingModel']>
  modelId: string
}

/**
 * The reranking model for knowledge search (KNOWLEDGE_RERANK_MODEL, e.g.
 * voyage/rerank-2.5-lite), or null when none is set or there is no gateway
 * key: results then keep their hybrid order.
 */
export function getRerankModel(): RerankModelHandle | null {
  const modelId = env.KNOWLEDGE_RERANK_MODEL?.trim()
  if (!gatewayClient || !modelId) return null
  return { model: gatewayClient.rerankingModel(modelId), modelId }
}

export { EPHEMERAL_CACHE } from './ai/cache-breakpoints'
export { EMPTY_USAGE, type CallUsage } from './ai/usage'
