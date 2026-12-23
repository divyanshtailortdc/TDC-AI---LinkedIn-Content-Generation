import { ASSISTANT_NAME } from './name'
import 'server-only'

import {
  chatFileValueOf,
  loadStoredBytes,
  statStoredFile
} from '@/lib/media/image-store'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { extractText, getDocumentProxy } from 'unpdf'
import {
  CHAT_FILE_LIMITS,
  chatFileTypeByExtension,
  UNSUPPORTED_FILE,
  type ChatFileType
} from './chat-files'

/**
 * Reads the files attached to a chat for the model (./chat-files.ts). Only
 * files under this chat's own prefix can be named, and each is checked to be
 * what its name says: a PDF starts as one, an image decodes. A PDF the model
 * would refuse (too many pages, encrypted) is turned away here, with a
 * reason, so it cannot fail every turn it is shown. Images are made
 * smaller first: the model sees no more than about 1,500 pixels a side, and
 * a smaller image costs less on every turn it is sent.
 */

/** The longest side the model reads an image at; larger ones are scaled down. */
const IMAGE_MAX_SIDE = 1568

export type LoadedChatFile =
  | { ok: true; mediaType: string; data: string }
  | { ok: false; error: string }

/** A chat file as the model reads it: a checked PDF, or an image made smaller. */
export type ReadChatFile =
  | { ok: true; type: ChatFileType; mediaType: string; bytes: Buffer }
  | { ok: false; error: string }

const NOT_FOUND = 'The file was not found. Attach it again.'
const UNREADABLE = 'The file could not be read. Attach it again, or another copy.'

/** The file, base64, for a message to the model. */
export async function loadChatFile(
  scope: { accountId: string; chatId: string },
  fileId: string
): Promise<LoadedChatFile> {
  const file = await readChatFile(scope, fileId)
  return file.ok
    ? { ok: true, mediaType: file.mediaType, data: file.bytes.toString('base64') }
    : file
}

type ReadFile = Extract<ReadChatFile, { ok: true }>

/**
 * Files read lately, by identity, chat and file. A chat file never changes
 * (each upload gets a new id), and the newest questions' files go to the
 * model on every turn, so each turn read the same file from the bucket
 * again: about a quarter of a second, more when cold, before the model could
 * start, and again when ideas are found in it. Kept in this process only,
 * for a while after their last use, within a size budget, oldest use
 * dropped first. Only files that read correctly are kept.
 */
const RECENT_FILE_TTL_MS = 10 * 60_000
const RECENT_FILES_MAX_BYTES = 64 * 1024 * 1024

declare global {
  var __recentChatFiles:
    | { files: Map<string, { file: ReadFile; usedAt: number }>; bytes: number }
    | undefined
}

const recentFiles = () =>
  (globalThis.__recentChatFiles ??= { files: new Map(), bytes: 0 })

function forgetFile(key: string) {
  const recent = recentFiles()
  const entry = recent.files.get(key)
  if (!entry) return
  recent.files.delete(key)
  recent.bytes -= entry.file.bytes.byteLength
}

function recentFile(key: string, now = Date.now()): ReadFile | null {
  const entry = recentFiles().files.get(key)
  if (!entry) return null
  forgetFile(key)
  if (now - entry.usedAt > RECENT_FILE_TTL_MS) return null
  // Back in as the latest used.
  rememberFile(key, entry.file, now)
  return entry.file
}

function rememberFile(key: string, file: ReadFile, now = Date.now()) {
  const recent = recentFiles()
  forgetFile(key)
  recent.files.set(key, { file, usedAt: now })
  recent.bytes += file.bytes.byteLength
  for (const old of recent.files.keys()) {
    if (recent.bytes <= RECENT_FILES_MAX_BYTES) break
    forgetFile(old)
  }
}

/**
 * The file, checked, as the model reads it. Callers share the bytes of a
 * file read lately: read them, do not change them.
 */
export async function readChatFile(
  scope: { accountId: string; chatId: string },
  fileId: string
): Promise<ReadChatFile> {
  const key = `${scope.accountId}/${scope.chatId}/${fileId}`
  const known = recentFile(key)
  if (known) return known
  const file = await readStoredChatFile(scope, fileId)
  if (file.ok) rememberFile(key, file)
  return file
}

async function readStoredChatFile(
  scope: { accountId: string; chatId: string },
  fileId: string
): Promise<ReadChatFile> {
  const value = chatFileValueOf(scope.accountId, scope.chatId, fileId)
  const type = chatFileTypeByExtension(fileId.slice(fileId.lastIndexOf('.') + 1))
  if (!value) return { ok: false, error: NOT_FOUND }
  if (!type) return { ok: false, error: UNSUPPORTED_FILE }
  try {
    const stat = await statStoredFile(value)
    if (!stat) return { ok: false, error: NOT_FOUND }
    if (stat.byteSize > CHAT_FILE_LIMITS.maxBytes)
      return { ok: false, error: 'The file is too large to read.' }
    const bytes = await loadStoredBytes(value)
    if (type.kind === 'pdf') {
      const problem = await pdfProblem(bytes)
      if (problem) return { ok: false, error: problem }
      return { ok: true, type, mediaType: type.mediaType, bytes }
    }
    const image = await smallerImage(bytes, type.mediaType)
    return { ok: true, type, mediaType: image.mediaType, bytes: image.buffer }
  } catch (err) {
    console.error(`Kavi could not read chat file ${fileId}:`, err)
    return { ok: false, error: UNREADABLE }
  }
}

/**
 * The text of each page of a PDF, for checking what the model quotes from
 * it. Null when it cannot be read; a page that is a picture (a scan) has
 * no text.
 */
export async function pdfPageTexts(bytes: Uint8Array): Promise<string[] | null> {
  try {
    // A copy: pdf.js takes over the buffer it is given.
    const pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 })
    try {
      const { text } = await extractText(pdf, { mergePages: false })
      return text
    } finally {
      await pdf.loadingTask.destroy()
    }
  } catch (err) {
    console.error('Could not read the text of a PDF:', err)
    return null
  }
}

/** Why the model cannot read this PDF, or null. */
export async function pdfProblem(bytes: Uint8Array): Promise<string | null> {
  if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-')
    return 'The file is not a PDF.'
  let encrypted: boolean
  let pages: number
  try {
    const pdf = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false
    })
    encrypted = pdf.isEncrypted
    pages = pdf.getPageCount()
  } catch {
    // pdf-lib cannot parse every PDF the model can read: let the model try.
    return null
  }
  if (encrypted)
    return 'The PDF is protected (encrypted). Save or print it as a new PDF without protection, and attach that.'
  if (pages > CHAT_FILE_LIMITS.maxPdfPages)
    return `The PDF has ${pages} pages; ${ASSISTANT_NAME} reads at most ${CHAT_FILE_LIMITS.maxPdfPages}. Attach the part you need.`
  return null
}

/** The image upright and at most IMAGE_MAX_SIDE a side, in its own format. */
async function smallerImage(
  bytes: Buffer,
  mediaType: string
): Promise<{ buffer: Buffer; mediaType: string }> {
  const resized = sharp(bytes, { limitInputPixels: 100_000_000 })
    .rotate()
    .resize({
      width: IMAGE_MAX_SIDE,
      height: IMAGE_MAX_SIDE,
      fit: 'inside',
      withoutEnlargement: true
    })
  if (mediaType === 'image/png')
    return { buffer: await resized.png().toBuffer(), mediaType }
  if (mediaType === 'image/webp')
    return { buffer: await resized.webp({ quality: 85 }).toBuffer(), mediaType }
  return {
    buffer: await resized.jpeg({ quality: 85 }).toBuffer(),
    mediaType: 'image/jpeg'
  }
}
