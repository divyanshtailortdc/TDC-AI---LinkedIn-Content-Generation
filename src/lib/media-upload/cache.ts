import { createHash } from 'node:crypto'
import type { MediaAnalysis } from '~/lib/ai/skills/media-post/schema'
import {
  deleteUploadSidecar,
  loadUploadSidecar,
  storeUploadSidecar
} from '~/lib/media/image-store'
import type { ModelImage } from './inspect'

/**
 * Reuses extracted video metadata, frames, transcripts, and intermediate
 * video understanding across retries or "Write again" requests for the same
 * upload without database migrations.
 *
 * Isolation: every cache key includes `accountId` and `uploadId`, and the
 * sidecar object sits strictly under the account's own upload prefix.
 */

const MEMORY_CACHE_TTL_MS = 30 * 60 * 1000
const MEMORY_CACHE_MAX_ENTRIES = 12
const MAX_SIDECAR_CHARS = 120_000

export interface CachedMediaArtifacts {
  width: number | null
  height: number | null
  durationSeconds: number | null
  byteSize: number
  hasAudio: boolean
  frameTimes: number[]
  transcript: string
  transcriptNote: string
}

export interface CachedUnderstandingEntry {
  analysis: MediaAnalysis
  searchTopics: string[]
  updatedAt: number
}

interface StoredSidecarCache {
  version: 1
  accountId: string
  uploadId: string
  artifacts: CachedMediaArtifacts
  understandingByNotes: Record<string, CachedUnderstandingEntry>
}

interface MemoryCacheEntry {
  accountId: string
  uploadId: string
  artifacts?: CachedMediaArtifacts
  pictures?: ModelImage[]
  understandingByNotes: Record<string, CachedUnderstandingEntry>
  updatedAt: number
}

const memoryCache = new Map<string, MemoryCacheEntry>()

function cacheKey(accountId: string, uploadId: string): string {
  return `${accountId}::${uploadId}`
}

export function hashNotes(notes: string): string {
  return createHash('sha256').update(notes.trim()).digest('hex').slice(0, 16)
}

function pruneMemoryCache(now = Date.now()) {
  for (const [key, entry] of memoryCache.entries()) {
    if (now - entry.updatedAt > MEMORY_CACHE_TTL_MS) {
      memoryCache.delete(key)
    }
  }
  while (memoryCache.size > MEMORY_CACHE_MAX_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value
    if (!oldestKey) break
    memoryCache.delete(oldestKey)
  }
}

export function getMemoryCacheEntry(
  accountId: string,
  uploadId: string
): MemoryCacheEntry | null {
  const key = cacheKey(accountId, uploadId)
  const entry = memoryCache.get(key)
  if (!entry) return null
  if (Date.now() - entry.updatedAt > MEMORY_CACHE_TTL_MS) {
    memoryCache.delete(key)
    return null
  }
  if (entry.accountId !== accountId || entry.uploadId !== uploadId) return null
  // Refresh LRU order.
  memoryCache.delete(key)
  memoryCache.set(key, entry)
  return entry
}

export function setMemoryCacheEntry(
  accountId: string,
  uploadId: string,
  patch: {
    artifacts?: CachedMediaArtifacts
    pictures?: ModelImage[]
    notesKey?: string
    understanding?: CachedUnderstandingEntry
  }
): MemoryCacheEntry {
  const now = Date.now()
  pruneMemoryCache(now)
  const key = cacheKey(accountId, uploadId)
  const existing = getMemoryCacheEntry(accountId, uploadId)
  const next: MemoryCacheEntry = {
    accountId,
    uploadId,
    artifacts: patch.artifacts ?? existing?.artifacts,
    pictures: patch.pictures ?? existing?.pictures,
    understandingByNotes: { ...(existing?.understandingByNotes ?? {}) },
    updatedAt: now
  }
  if (patch.notesKey && patch.understanding) {
    next.understandingByNotes[patch.notesKey] = patch.understanding
  }
  memoryCache.set(key, next)
  return next
}

/**
 * Loads cached artifacts and intermediate understanding for `(accountId, uploadId)`.
 * Checks in-memory LRU first, then the S3 sidecar (if storage is configured).
 */
export async function loadUploadAnalysisCache(
  accountId: string,
  uploadId: string,
  uploadValue: string
): Promise<{
  artifacts: CachedMediaArtifacts | null
  pictures: ModelImage[] | null
  understandingByNotes: Record<string, CachedUnderstandingEntry>
}> {
  const mem = getMemoryCacheEntry(accountId, uploadId)
  if (mem?.artifacts) {
    return {
      artifacts: mem.artifacts,
      pictures: mem.pictures ?? null,
      understandingByNotes: mem.understandingByNotes
    }
  }

  const raw = await loadUploadSidecar(uploadValue)
  if (!raw || raw.length > MAX_SIDECAR_CHARS) {
    return { artifacts: null, pictures: null, understandingByNotes: {} }
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSidecarCache>
    if (
      parsed.version !== 1 ||
      parsed.accountId !== accountId ||
      parsed.uploadId !== uploadId ||
      !parsed.artifacts
    ) {
      return { artifacts: null, pictures: null, understandingByNotes: {} }
    }
    const understandingByNotes =
      parsed.understandingByNotes &&
      typeof parsed.understandingByNotes === 'object'
        ? parsed.understandingByNotes
        : {}
    setMemoryCacheEntry(accountId, uploadId, {
      artifacts: parsed.artifacts
    })
    const cachedMem = getMemoryCacheEntry(accountId, uploadId)
    if (cachedMem) {
      cachedMem.understandingByNotes = { ...understandingByNotes }
    }
    return {
      artifacts: parsed.artifacts,
      pictures: null,
      understandingByNotes
    }
  } catch {
    return { artifacts: null, pictures: null, understandingByNotes: {} }
  }
}

/**
 * Persists extracted artifacts + intermediate understanding to memory and S3 sidecar.
 * Non-fatal on storage failure.
 */
export async function saveUploadAnalysisCache(input: {
  accountId: string
  uploadId: string
  uploadValue: string
  artifacts: CachedMediaArtifacts
  pictures?: ModelImage[]
  notesKey?: string
  understanding?: CachedUnderstandingEntry
}): Promise<void> {
  const entry = setMemoryCacheEntry(input.accountId, input.uploadId, {
    artifacts: input.artifacts,
    pictures: input.pictures,
    notesKey: input.notesKey,
    understanding: input.understanding
  })

  const payload: StoredSidecarCache = {
    version: 1,
    accountId: input.accountId,
    uploadId: input.uploadId,
    artifacts: input.artifacts,
    understandingByNotes: entry.understandingByNotes
  }
  const serialized = JSON.stringify(payload)
  if (serialized.length <= MAX_SIDECAR_CHARS) {
    await storeUploadSidecar(input.uploadValue, serialized)
  }
}

/** Clears both memory and S3 sidecar caches for a consumed upload. */
export async function clearUploadAnalysisCache(
  accountId: string,
  uploadId: string,
  uploadValue: string
): Promise<void> {
  memoryCache.delete(cacheKey(accountId, uploadId))
  await deleteUploadSidecar(uploadValue)
}
