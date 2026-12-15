/**
 * Which model the app uses, in a file with no dependencies so the cost
 * accounting in `usage.ts` (kept free of env so it can be unit tested) can
 * share it. `src/lib/ai.ts` re-exports these.
 *
 * All models route through Vercel AI Gateway (`AI_GATEWAY_API_KEY`) when
 * configured, allowing any supported provider/model ID (Anthropic, OpenAI,
 * Google, etc.) to be configured directly here or per stage in `src/lib/ai.ts`.
 */

/** Reasoning-heavy work: ideation, drafting and AI setup. */
export const defaultModel = 'claude-sonnet-5-5'

/**
 * Mechanical work where judgment matters less than throughput: extracting
 * facts from a document or email, picking links or pages from a list,
 * writing a few search phrases. Haiku 5.5 is the current Haiku, at a tenth
 * of Haiku 4.5's price ($0.10 / $0.50 per million tokens against $1 / $5)
 * and a twentieth of Sonnet 5.5's. A call on it that fails outright is made
 * once more on the default model (runSkill).
 */
export const fastModel = 'claude-haiku-5-5'

/**
 * Distils an author's feedback into writing preferences (stage 'learning',
 * src/lib/learning/distill.ts). The simulated-reviewer eval
 * (debug/learning/eval-distill.mts, 2026-12-15: six hidden preferences in 11
 * pieces of feedback, four one-off corrections) scored Haiku 5.5 and Sonnet
 * 5.5 the same, every judgment right, every preference found, none invented
 * or naming a one-off's specifics, twice each; Haiku at $0.0009 a batch,
 * Sonnet $0.017. A failed call is retried on Sonnet (runSkill).
 */
export const learningModel: string = fastModel

/** Multimodal model used to analyze video keyframes + transcripts via AI Gateway. */
export const videoVisionModel: string = defaultModel

/** Language model used to strategize and generate media-based social posts. */
export const mediaPostModel: string = defaultModel

/** Language model used for the semantic quality evaluation stage. */
export const mediaReviewModel: string = defaultModel

/** Gateway transcription model used for extracting speech from video audio. */
export const defaultTranscriptionModel: string = 'openai/gpt-4o-mini-transcribe'

/** Optional fallback transcription model if the primary model fails. */
export const fallbackTranscriptionModel: string = 'openai/whisper-1'

/** Gateway transcription models verified in @ai-sdk/gateway. */
export const SUPPORTED_TRANSCRIPTION_MODELS = [
  'openai/gpt-4o-mini-transcribe',
  'openai/gpt-4o-transcribe',
  'openai/whisper-1',
  'openai/gpt-realtime-whisper',
  'google/gemini-3.5-transcribe',
  'google/gemini-3.5-transcribe-live',
  'fish-audio/transcribe-1',
  'fish-audio/transcribe-1-free',
  'spacexai/grok-stt'
] as const

const TEXT_ONLY_PATTERNS = [
  /embedding/i,
  /rerank/i,
  /transcribe/i,
  /whisper/i,
  /\bgrok-stt\b/i,
  /deepseek-r1/i,
  /deepseek-v3/i,
  /gpt-oss/i,
  /llama-3\./i,
  /mistral-nemo/i,
  /codestral/i
]

const VISION_CAPABLE_PATTERNS = [
  /^anthropic\/claude-/i,
  /^claude-/i,
  /^google\/gemini-/i,
  /^google\/gemma-4/i,
  /^openai\/gpt-4o/i,
  /^openai\/gpt-4\.1/i,
  /^openai\/gpt-5/i,
  /^openai\/gpt-6/i,
  /^openai\/o[134]/i,
  /^meta\/llama-4/i,
  /^alibaba\/qwen3.*vl/i,
  /^mistral\/pixtral/i
]

/**
 * Verifies that a model id supports image/frame inputs before sending video
 * frames. Unknown custom gateway IDs pass unless clearly text-only/audio-only.
 */
export function isVisionCapableModel(modelId: string): boolean {
  const id = modelId.trim()
  if (!id) return false
  if (TEXT_ONLY_PATTERNS.some(pattern => pattern.test(id))) return false
  if (VISION_CAPABLE_PATTERNS.some(pattern => pattern.test(id))) return true
  return id.includes('/')
}

/**
 * Verifies that a model id supports audio transcription via AI Gateway.
 */
export function isTranscriptionCapableModel(modelId: string): boolean {
  const id = modelId.trim()
  if (!id) return false
  if (
    (SUPPORTED_TRANSCRIPTION_MODELS as readonly string[]).includes(id)
  ) {
    return true
  }
  return /transcribe|whisper|-stt$/i.test(id)
}

/** True when the model is an Anthropic Claude model (direct or via gateway). */
export function isAnthropicModel(modelId: string): boolean {
  const id = modelId.trim()
  return !id.includes('/') || id.startsWith('anthropic/')
}
