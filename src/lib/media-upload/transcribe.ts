import 'server-only'

import { transcribe } from 'ai'
import { gatewayClient } from '@/lib/ai'
import {
  defaultTranscriptionModel,
  fallbackTranscriptionModel,
  isTranscriptionCapableModel
} from '@/lib/models'
import { SkillError } from '~/lib/ai/run-skill'
import {
  AiSpendLimitError,
  assertWithinAiSpendLimit,
  recordAiSpend
} from '~/lib/ai/spend'
import {
  addUsage,
  EMPTY_USAGE,
  readGatewayCost,
  type CallUsage
} from '~/lib/ai/usage'
import { findFfmpeg } from '~/lib/video/render/binaries'
import { runFfmpeg } from './inspect'

/**
 * What is said in an uploaded video, as text: its sound is taken out with
 * ffmpeg (mono MP3 at 16 kHz, small enough to send) in ten-minute parts, each
 * transcribed through the AI gateway, the parts joined in order. The models
 * the app writes with read images, not sound, so a blog written from a talk
 * or a demo's voice-over would otherwise know only its frames.
 *
 * Only through the gateway: a direct Anthropic key has no transcription
 * model. Without the gateway, or when a part cannot be read, the video is
 * read from its frames alone and the note says why.
 */

export const TRANSCRIPTION_MODEL_ID = defaultTranscriptionModel
/** The model's published price, for a call the gateway did not report a cost for. */
const USD_PER_MINUTE = 0.003
/** One part: well inside the model's ~23-minute limit and 25 MB upload cap. */
const PART_SECONDS = 600
/** Parts transcribed at once. */
const CONCURRENCY = 3
/** One part's transcription, at most. */
const PART_TIMEOUT_MS = 120_000
/** An MP3 part smaller than this holds no sound worth sending (32 kbps: ~0.5 s). */
const MIN_PART_BYTES = 2_000

export const canTranscribe = () => Boolean(gatewayClient)

/** Returns the configured transcription model and optional verified fallback. */
export function resolveTranscriptionModels(): {
  primary: string
  fallback: string | null
} {
  const primary = isTranscriptionCapableModel(defaultTranscriptionModel)
    ? defaultTranscriptionModel
    : 'openai/gpt-4o-mini-transcribe'
  const fallback =
    fallbackTranscriptionModel &&
    fallbackTranscriptionModel !== primary &&
    isTranscriptionCapableModel(fallbackTranscriptionModel)
      ? fallbackTranscriptionModel
      : null
  return { primary, fallback }
}

export type HeardVideo = {
  /** What is said, in order; '' when nothing was heard. */
  text: string
  /** Why there is no text, or what was left out; '' when all was read. */
  note: string
  usage: CallUsage
}

const usageOf = (providerMetadata: unknown, seconds: number): CallUsage => {
  const billed = readGatewayCost(providerMetadata)
  return {
    ...EMPTY_USAGE,
    calls: 1,
    costUsd: billed ?? (seconds / 60) * USD_PER_MINUTE,
    billedCalls: billed === null ? 0 : 1,
    estimatedCalls: billed === null ? 1 : 0
  }
}

/** One part of the video's sound as MP3 bytes, or null when it has none. */
async function audioPart(
  ffmpeg: string,
  file: string,
  startSeconds: number,
  signal?: AbortSignal
): Promise<Uint8Array | null> {
  const run = await runFfmpeg(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      String(startSeconds),
      '-t',
      String(PART_SECONDS),
      '-i',
      file,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-b:a',
      '32k',
      '-f',
      'mp3',
      'pipe:1'
    ],
    signal
  )
  signal?.throwIfAborted()
  return run.stdout.length >= MIN_PART_BYTES ? new Uint8Array(run.stdout) : null
}

/**
 * Transcribes the speech in a video on disk, up to `maxSeconds` of it.
 * Charged to the caller's withAiSpend scope as 'transcription'. Throws only
 * a SkillError for the user's spending limit and an abort; anything else
 * leaves the text empty with a note.
 */
export async function transcribeVideo(
  file: string,
  input: { durationSeconds: number | null; maxSeconds: number },
  signal?: AbortSignal
): Promise<HeardVideo> {
  if (!gatewayClient) {
    return {
      text: '',
      note: 'Not transcribed: transcription needs the AI gateway (AI_GATEWAY_API_KEY).',
      usage: EMPTY_USAGE
    }
  }
  try {
    await assertWithinAiSpendLimit()
  } catch (error) {
    if (error instanceof AiSpendLimitError)
      throw new SkillError(error.message, 'spend_limit')
    throw error
  }
  const { primary, fallback } = resolveTranscriptionModels()
  const primaryModel = gatewayClient.transcriptionModel(primary)
  const fallbackModel = fallback
    ? gatewayClient.transcriptionModel(fallback)
    : null
  const ffmpeg = await findFfmpeg()
  const length = input.durationSeconds ?? input.maxSeconds
  const heardSeconds = Math.min(length, input.maxSeconds)
  const starts = Array.from(
    { length: Math.max(1, Math.ceil(heardSeconds / PART_SECONDS)) },
    (_, i) => i * PART_SECONDS
  )

  const texts: string[] = new Array(starts.length).fill('')
  let usage: CallUsage = EMPTY_USAGE
  let failed = 0
  let next = 0
  const transcribeAudioPart = async (
    audio: Uint8Array,
    seconds: number
  ): Promise<{ text: string; usedModel: string; cost: CallUsage }> => {
    const abortSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(PART_TIMEOUT_MS)])
      : AbortSignal.timeout(PART_TIMEOUT_MS)
    try {
      const result = await transcribe({
        model: primaryModel,
        audio,
        maxRetries: 1,
        abortSignal
      })
      return {
        text: result.text.replace(/\s+/g, ' ').trim(),
        usedModel: primary,
        cost: usageOf(result.providerMetadata, seconds)
      }
    } catch (primaryErr) {
      signal?.throwIfAborted()
      if (!fallbackModel || !fallback) throw primaryErr
      console.warn(
        `Primary transcription (${primary}) failed, retrying with ${fallback}:`,
        primaryErr
      )
      const result = await transcribe({
        model: fallbackModel,
        audio,
        maxRetries: 1,
        abortSignal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(PART_TIMEOUT_MS)])
          : AbortSignal.timeout(PART_TIMEOUT_MS)
      })
      return {
        text: result.text.replace(/\s+/g, ' ').trim(),
        usedModel: fallback,
        cost: usageOf(result.providerMetadata, seconds)
      }
    }
  }

  const work = async () => {
    while (next < starts.length) {
      const index = next++
      const start = starts[index]!
      try {
        const audio = await audioPart(ffmpeg, file, start, signal)
        if (!audio) continue
        const seconds = Math.min(PART_SECONDS, Math.max(0, length - start))
        const { text: partText, usedModel, cost } = await transcribeAudioPart(
          audio,
          seconds
        )
        usage = addUsage(usage, cost)
        await recordAiSpend({
          stage: 'transcription',
          modelId: usedModel,
          usage: cost
        })
        texts[index] = partText
      } catch (error) {
        signal?.throwIfAborted()
        failed++
        console.warn(`Transcribing part ${index + 1} of a video failed:`, error)
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, starts.length) }, work)
  )

  const text = texts.filter(Boolean).join(' ')
  const notes: string[] = []
  if (failed === starts.length) {
    notes.push('The speech could not be transcribed; the video was read from its frames.')
  } else if (failed > 0) {
    notes.push(`${failed} of ${starts.length} ten-minute parts could not be transcribed.`)
  } else if (!text) {
    notes.push('No speech was heard in the video.')
  }
  if (length > input.maxSeconds) {
    notes.push(`Only the first ${Math.round(input.maxSeconds / 60)} minutes were transcribed.`)
  }
  return { text, note: notes.join(' '), usage }
}
