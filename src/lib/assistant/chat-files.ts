import { ASSISTANT_NAME } from './name'
import type { FileUIPart, UIMessage } from 'ai'

/**
 * Files the user attaches to a message for Kavi to read: PDFs and images.
 * The browser puts the file straight into the bucket (a PDF can be far over
 * what one request to the app may carry) under the chat's own prefix, and
 * the message holds only a reference to it, `robin-file:<id>`. On each turn
 * the server reads the files of the newest questions and hands them to the
 * model (./chat-files-server.ts); nothing else of a file is kept in the chat.
 *
 * The rules both sides check: the browser to say what is wrong before
 * uploading, the server again because the browser can be bypassed. No server
 * code here.
 */

const MB = 1024 * 1024

export const CHAT_FILE_TYPES = [
  { mediaType: 'application/pdf', extension: 'pdf', kind: 'pdf' },
  { mediaType: 'image/jpeg', extension: 'jpg', kind: 'image' },
  { mediaType: 'image/png', extension: 'png', kind: 'image' },
  { mediaType: 'image/webp', extension: 'webp', kind: 'image' }
] as const

export type ChatFileType = (typeof CHAT_FILE_TYPES)[number]

/** For a file input's `accept`. */
export const CHAT_FILE_ACCEPT = CHAT_FILE_TYPES.map(t => t.mediaType).join(',')

export const CHAT_FILE_LIMITS = {
  /** Largest file. Images are made smaller before the model sees them. */
  maxBytes: 10 * MB,
  /** Files on one message. */
  perMessage: 4,
  /** The model sees the files of this many newest questions; older ones become a note. */
  shownTurns: 3,
  /** And at most this much of them (base64), newest first: the model's request has a size limit. */
  shownChars: 24_000_000,
  /** The model reads a PDF of at most this many pages. */
  maxPdfPages: 100
} as const

// Named for the assistant's first name, Robin: saved chats hold it, so it stays.
const REF_PREFIX = 'robin-file:'
const FILE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.([a-z0-9]{2,5})$/

export const UNSUPPORTED_FILE = `${ASSISTANT_NAME} reads PDFs and JPEG, PNG or WebP images.`

export function chatFileTypeOf(mediaType: string): ChatFileType | null {
  return CHAT_FILE_TYPES.find(t => t.mediaType === mediaType) ?? null
}

export function chatFileTypeByExtension(extension: string): ChatFileType | null {
  return CHAT_FILE_TYPES.find(t => t.extension === extension) ?? null
}

/** What is wrong with a file before it is uploaded, or null. */
export function chatFileProblem(file: { type: string; size: number }): string | null {
  if (!chatFileTypeOf(file.type)) return UNSUPPORTED_FILE
  if (file.size <= 0) return 'That file is empty.'
  if (file.size > CHAT_FILE_LIMITS.maxBytes)
    return `That file is over ${CHAT_FILE_LIMITS.maxBytes / MB} MB.`
  return null
}

/** A file's name as the chat shows it: no control characters, not too long. */
export function cleanChatFileName(name: unknown): string {
  const clean =
    typeof name === 'string'
      ? name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120)
      : ''
  return clean || 'file'
}

/** The url a message's file part holds for an uploaded file. */
export const chatFileUrl = (fileId: string) => `${REF_PREFIX}${fileId}`

/** The uploaded file's id ("<uuid>.<ext>") a url names, or null. */
export function chatFileIdOf(url: unknown): string | null {
  if (typeof url !== 'string' || !url.startsWith(REF_PREFIX)) return null
  const id = url.slice(REF_PREFIX.length)
  return FILE_ID.test(id) ? id : null
}

export interface ChatFileRef {
  fileId: string
  type: ChatFileType
  filename: string
}

/**
 * The uploaded file a message part names: a file part whose url is one of
 * ours and whose type matches its id's extension. Null for anything else
 * (a data URL, a web link), which the server never reads.
 */
export function chatFileOf(part: unknown): ChatFileRef | null {
  if (!part || typeof part !== 'object') return null
  const file = part as Partial<FileUIPart>
  if (file.type !== 'file') return null
  const fileId = chatFileIdOf(file.url)
  if (!fileId) return null
  const type = chatFileTypeByExtension(fileId.slice(fileId.lastIndexOf('.') + 1))
  if (!type || type.mediaType !== file.mediaType) return null
  return { fileId, type, filename: cleanChatFileName(file.filename) }
}

/** A message part for an uploaded file. */
export function chatFilePart(ref: {
  fileId: string
  mediaType: string
  filename: string
}): FileUIPart {
  return {
    type: 'file',
    mediaType: ref.mediaType,
    filename: cleanChatFileName(ref.filename),
    url: chatFileUrl(ref.fileId)
  }
}

/** The uploaded files of a message. */
export const chatFilesOf = (message: UIMessage): ChatFileRef[] =>
  message.parts.flatMap(part => {
    const ref = chatFileOf(part)
    return ref ? [ref] : []
  })

/**
 * Every file the user attached in these messages, newest first, each once:
 * what Kavi may make ideas from (ideasFromFile). A name attached twice
 * means its newest copy.
 */
export function chatFilesIn(messages: UIMessage[]): ChatFileRef[] {
  const seen = new Set<string>()
  const files: ChatFileRef[] = []
  for (const message of [...messages].reverse()) {
    if (message.role !== 'user') continue
    for (const ref of chatFilesOf(message)) {
      if (seen.has(ref.fileId)) continue
      seen.add(ref.fileId)
      files.push(ref)
    }
  }
  return files
}

/** The files of the newest message that has any. */
export function newestChatFiles(messages: UIMessage[]): ChatFileRef[] {
  for (const message of [...messages].reverse()) {
    if (message.role !== 'user') continue
    const files = chatFilesOf(message)
    if (files.length > 0) return files
  }
  return []
}
