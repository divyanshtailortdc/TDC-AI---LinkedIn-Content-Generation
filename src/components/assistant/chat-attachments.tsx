'use client'

import {
  assistantFileLinks,
  startAssistantFileUpload
} from '@/app/(app)/assistant-actions'
import { ProgressBar } from '@/components/ui/meter'
import { FOCUS_RING, TONES } from '@/components/ui/tone'
import {
  CHAT_FILE_LIMITS,
  chatFileProblem,
  chatFilePart,
  chatFileIdOf,
  chatFileUrl,
  type ChatFileRef
} from '@/lib/assistant/chat-files'
import { cn } from '@/lib/cn'
import { putFile } from '@/lib/media-upload/browser-upload'
import type { FileUIPart } from 'ai'
import {
  AlertCircle,
  ArrowUpRight,
  File as FileIcon,
  FileText,
  Image as ImageIcon,
  RotateCcw,
  X
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

/**
 * Files attached to the message being written in Robin's chat, and the files
 * of messages already sent (src/lib/assistant/chat-files.ts). Each file goes
 * straight to the bucket on a signed link as soon as it is picked, so the
 * message carries only its reference.
 */

export interface Attachment {
  id: string
  name: string
  mediaType: string
  /** In bytes. */
  size: number
  status: 'uploading' | 'ready' | 'failed'
  progress: number
  error?: string
  /** A failed upload can be tried again; a file of the wrong type or size cannot. */
  retryable?: boolean
  /** The url the message part holds, once uploaded. */
  url?: string
  /** A local preview of an image. */
  preview?: string
}

let nextId = 0

export function useAttachments({
  identityId,
  chatId
}: {
  identityId: string
  chatId: string
}) {
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [problem, setProblem] = useState<string>()
  const controllers = useRef(new Map<string, AbortController>())
  const previews = useRef(new Set<string>())
  // The picked files, kept so a failed upload can be tried again.
  const files = useRef(new Map<string, File>())

  const update = (id: string, change: Partial<Attachment>) =>
    setAttachments(now =>
      now.map(a => (a.id === id ? { ...a, ...change } : a))
    )

  const upload = useCallback(
    async (id: string, file: File) => {
      const controller = new AbortController()
      controllers.current.set(id, controller)
      try {
        const target = await startAssistantFileUpload(identityId, chatId, {
          mediaType: file.type,
          size: file.size
        })
        if (!target.success) throw new Error(target.error)
        await putFile(
          target.uploadUrl,
          file,
          target.mediaType,
          progress => update(id, { progress }),
          controller.signal
        )
        update(id, { status: 'ready', progress: 1, url: target.url })
      } catch (err) {
        if (controller.signal.aborted) return
        update(id, {
          status: 'failed',
          retryable: true,
          error:
            err instanceof Error ? err.message : 'The file could not be attached.'
        })
      } finally {
        controllers.current.delete(id)
      }
    },
    [identityId, chatId]
  )

  const add = useCallback(
    (picked: File[]) => {
      setProblem(undefined)
      const room = CHAT_FILE_LIMITS.perMessage - attachments.length
      if (picked.length > room)
        setProblem(
          `Attach at most ${CHAT_FILE_LIMITS.perMessage} files to one message.`
        )
      const added = picked.slice(0, Math.max(0, room)).map(file => {
        const problem = chatFileProblem(file)
        const preview =
          !problem && file.type.startsWith('image/')
            ? URL.createObjectURL(file)
            : undefined
        if (preview) previews.current.add(preview)
        const attachment: Attachment = {
          id: `file-${++nextId}`,
          name: file.name || 'file',
          mediaType: file.type,
          size: file.size,
          status: problem ? 'failed' : 'uploading',
          progress: 0,
          error: problem ?? undefined,
          retryable: false,
          preview
        }
        if (!problem) files.current.set(attachment.id, file)
        return { attachment, file, problem }
      })
      setAttachments(now => [...now, ...added.map(a => a.attachment)])
      for (const { attachment, file, problem } of added)
        if (!problem) void upload(attachment.id, file)
    },
    [attachments.length, upload]
  )

  /** Uploads a file that failed once more. */
  const retry = useCallback(
    (id: string) => {
      const file = files.current.get(id)
      if (!file || controllers.current.has(id)) return
      update(id, {
        status: 'uploading',
        progress: 0,
        error: undefined,
        retryable: false
      })
      void upload(id, file)
    },
    [upload]
  )

  const remove = useCallback((id: string) => {
    controllers.current.get(id)?.abort()
    files.current.delete(id)
    setAttachments(now => {
      const gone = now.find(a => a.id === id)
      if (gone?.preview) {
        URL.revokeObjectURL(gone.preview)
        previews.current.delete(gone.preview)
      }
      return now.filter(a => a.id !== id)
    })
    setProblem(undefined)
  }, [])

  /** After sending: the files go with the message; the previews are let go. */
  const clear = useCallback(() => {
    for (const url of previews.current) URL.revokeObjectURL(url)
    previews.current.clear()
    files.current.clear()
    setAttachments([])
    setProblem(undefined)
  }, [])

  useEffect(() => {
    const running = controllers.current
    const urls = previews.current
    return () => {
      for (const controller of running.values()) controller.abort()
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }, [])

  const parts = useMemo(
    (): FileUIPart[] =>
      attachments.flatMap(a => {
        const fileId = a.status === 'ready' ? chatFileIdOf(a.url) : null
        return fileId
          ? [chatFilePart({ fileId, mediaType: a.mediaType, filename: a.name })]
          : []
      }),
    [attachments]
  )

  return {
    attachments,
    problem,
    add,
    retry,
    remove,
    clear,
    /** The message parts of the files ready to send. */
    parts,
    uploading: attachments.some(a => a.status === 'uploading')
  }
}

/** "PDF", "PNG"…: the short name of a file's type, or of its extension. */
function kindLabel(mediaType: string, name = ''): string {
  if (mediaType === 'application/pdf') return 'PDF'
  if (mediaType === 'image/jpeg') return 'JPG'
  if (mediaType.startsWith('image/'))
    return mediaType.slice(6).toUpperCase().slice(0, 4)
  const extension = name.includes('.') ? name.split('.').pop() : ''
  return extension ? extension.toUpperCase().slice(0, 4) : 'FILE'
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** The files picked for the message being written, above the text box. */
export function AttachmentTray({
  attachments,
  problem,
  onRemove,
  onRetry
}: {
  attachments: Attachment[]
  problem?: string
  onRemove: (id: string) => void
  onRetry: (id: string) => void
}) {
  if (attachments.length === 0 && !problem) return null
  return (
    <div className="space-y-2 px-2.5 pt-2.5">
      {attachments.length > 0 && (
        <ul
          className="grid grid-cols-1 gap-2 min-[440px]:grid-cols-2"
          aria-label="Attached files"
        >
          {attachments.map(a => {
            const failed = a.status === 'failed'
            return (
              <li
                key={a.id}
                className={cn(
                  'bg-background relative flex min-w-0 items-center gap-2.5 rounded-xl border p-2 pr-8',
                  failed ? TONES.danger.border : 'border-border'
                )}
              >
                <FileThumb
                  name={a.name}
                  mediaType={a.mediaType}
                  src={a.preview}
                  dim={a.status === 'uploading'}
                />
                <div className="min-w-0 flex-1">
                  <p
                    className="text-foreground truncate text-xs font-medium"
                    title={a.name}
                  >
                    {a.name}
                  </p>
                  {a.status === 'uploading' && (
                    <>
                      <p className="text-muted text-[11px] tabular-nums">
                        Uploading… {Math.round(a.progress * 100)}%
                      </p>
                      <ProgressBar
                        value={a.progress * 100}
                        size="xs"
                        label={`Uploading ${a.name}`}
                        className="mt-1"
                      />
                    </>
                  )}
                  {a.status === 'ready' && (
                    <p className="text-muted text-[11px]">
                      {kindLabel(a.mediaType, a.name)} · {sizeLabel(a.size)}
                    </p>
                  )}
                  {failed && (
                    <>
                      <p
                        className={cn(
                          'flex items-start gap-1 text-[11px] leading-snug',
                          TONES.danger.text
                        )}
                      >
                        <AlertCircle
                          aria-hidden
                          className="mt-px h-3 w-3 shrink-0"
                        />
                        <span className="line-clamp-2" title={a.error}>
                          {a.error}
                        </span>
                      </p>
                      {a.retryable && (
                        <button
                          type="button"
                          onClick={() => onRetry(a.id)}
                          className={cn(
                            'text-brand-strong hover:bg-brand/10 mt-0.5 -ml-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[11px] font-medium transition-colors',
                            FOCUS_RING
                          )}
                        >
                          <RotateCcw aria-hidden className="h-3 w-3" />
                          Retry
                        </button>
                      )}
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onRemove(a.id)}
                  aria-label={`Remove ${a.name}`}
                  title="Remove"
                  className={cn(
                    'text-muted hover:text-foreground hover:bg-surface-hover absolute top-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-md transition-colors',
                    FOCUS_RING
                  )}
                >
                  <X aria-hidden className="h-3.5 w-3.5" />
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {problem && (
        <p
          className={cn(
            'flex items-center gap-1 text-[11px]',
            TONES.danger.text
          )}
        >
          <AlertCircle aria-hidden className="h-3 w-3 shrink-0" />
          {problem}
        </p>
      )}
    </div>
  )
}

function FileThumb({
  name,
  mediaType,
  src,
  dim
}: {
  name: string
  mediaType: string
  src?: string
  dim?: boolean
}) {
  if (src && mediaType.startsWith('image/'))
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a local or signed link
      <img
        src={src}
        alt={name}
        className={cn(
          'border-border h-10 w-10 shrink-0 rounded-lg border object-cover transition-opacity',
          dim && 'opacity-60'
        )}
      />
    )
  return <TypeIcon mediaType={mediaType} name={name} />
}

/** A PDF, image or other file's icon in a tinted square. */
function TypeIcon({ mediaType, name }: { mediaType: string; name?: string }) {
  const pdf = mediaType === 'application/pdf'
  const image = mediaType.startsWith('image/')
  const Icon = pdf ? FileText : image ? ImageIcon : FileIcon
  return (
    <span
      aria-hidden
      className={cn(
        'flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-lg',
        pdf
          ? cn(TONES.danger.soft, TONES.danger.text)
          : image
            ? cn(TONES.brand.soft, TONES.brand.text)
            : 'bg-surface-hover text-muted'
      )}
    >
      <Icon className="h-4 w-4" />
      <span className="mt-px text-[8px] leading-none font-bold tracking-wide">
        {kindLabel(mediaType, name)}
      </span>
    </span>
  )
}

/**
 * The files a sent message carries, above its text: images as small
 * pictures, PDFs by name; each opens in a new tab on a signed link.
 */
export function MessageFiles({
  identityId,
  chatId,
  files
}: {
  identityId: string
  chatId: string
  files: ChatFileRef[]
}) {
  const [links, setLinks] = useState<Record<string, string>>({})
  const key = files.map(file => chatFileUrl(file.fileId)).join(' ')

  useEffect(() => {
    if (!key) return
    let live = true
    assistantFileLinks(identityId, chatId, key.split(' '))
      .then(res => {
        if (live && res.success) setLinks(res.links)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [identityId, chatId, key])

  if (files.length === 0) return null
  return (
    <ul
      className="flex max-w-[85%] flex-wrap justify-end gap-2"
      aria-label="Attached files"
    >
      {files.map((file, i) => {
        const link = links[chatFileUrl(file.fileId)]
        const image = file.type.kind === 'image'
        const body =
          image && link ? (
            // eslint-disable-next-line @next/next/no-img-element -- a signed link
            <img
              src={link}
              alt={file.filename}
              className="border-border h-24 max-w-[180px] rounded-xl border object-cover transition-opacity group-hover:opacity-90"
            />
          ) : (
            <span className="border-border bg-surface group-hover:bg-surface-hover flex max-w-[230px] items-center gap-2.5 rounded-xl border p-2 pr-3 transition-colors">
              <TypeIcon mediaType={file.type.mediaType} />
              <span className="min-w-0">
                <span className="text-foreground block truncate text-xs font-medium">
                  {file.filename}
                </span>
                <span className="text-muted flex items-center gap-0.5 text-[11px]">
                  {kindLabel(file.type.mediaType)}
                  {link && (
                    <>
                      {' · Open'}
                      <ArrowUpRight aria-hidden className="h-3 w-3" />
                    </>
                  )}
                </span>
              </span>
            </span>
          )
        return (
          <li key={`${file.fileId}-${i}`}>
            {link ? (
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                title={`Open ${file.filename}`}
                className={cn('group block rounded-xl', FOCUS_RING)}
              >
                {body}
              </a>
            ) : (
              body
            )}
          </li>
        )
      })}
    </ul>
  )
}
