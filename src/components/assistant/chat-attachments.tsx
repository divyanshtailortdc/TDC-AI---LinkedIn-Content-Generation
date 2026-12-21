'use client'

import {
  assistantFileLinks,
  startAssistantFileUpload
} from '@/app/(app)/assistant-actions'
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
import { AlertCircle, FileText, Loader2, X } from 'lucide-react'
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
  status: 'uploading' | 'ready' | 'failed'
  progress: number
  error?: string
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
    (files: File[]) => {
      setProblem(undefined)
      const room = CHAT_FILE_LIMITS.perMessage - attachments.length
      if (files.length > room)
        setProblem(
          `Attach at most ${CHAT_FILE_LIMITS.perMessage} files to one message.`
        )
      const added = files.slice(0, Math.max(0, room)).map(file => {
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
          status: problem ? 'failed' : 'uploading',
          progress: 0,
          error: problem ?? undefined,
          preview
        }
        return { attachment, file, problem }
      })
      setAttachments(now => [...now, ...added.map(a => a.attachment)])
      for (const { attachment, file, problem } of added)
        if (!problem) void upload(attachment.id, file)
    },
    [attachments.length, upload]
  )

  const remove = useCallback((id: string) => {
    controllers.current.get(id)?.abort()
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
    remove,
    clear,
    /** The message parts of the files ready to send. */
    parts,
    uploading: attachments.some(a => a.status === 'uploading')
  }
}

/** The files picked for the message being written, above the text box. */
export function AttachmentTray({
  attachments,
  problem,
  onRemove
}: {
  attachments: Attachment[]
  problem?: string
  onRemove: (id: string) => void
}) {
  if (attachments.length === 0 && !problem) return null
  return (
    <div className="mb-2 space-y-1.5">
      {attachments.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Attached files">
          {attachments.map(a => (
            <li
              key={a.id}
              className={cn(
                'border-border bg-background flex max-w-full items-center gap-1.5 rounded-lg border py-1 pr-1 pl-1.5 text-xs',
                a.status === 'failed' &&
                  'border-rose-300 dark:border-rose-800'
              )}
            >
              <FileThumb name={a.name} mediaType={a.mediaType} src={a.preview} />
              <span className="min-w-0">
                <span className="text-foreground block max-w-[180px] truncate">
                  {a.name}
                </span>
                {a.status === 'uploading' && (
                  <span className="text-muted flex items-center gap-1 text-[11px]">
                    <Loader2 aria-hidden className="h-3 w-3 animate-spin" />
                    Uploading {Math.round(a.progress * 100)}%
                  </span>
                )}
                {a.status === 'failed' && (
                  <span className="flex max-w-[220px] items-start gap-1 text-[11px] text-rose-700 dark:text-rose-300">
                    <AlertCircle aria-hidden className="mt-px h-3 w-3 shrink-0" />
                    {a.error}
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={() => onRemove(a.id)}
                aria-label={`Remove ${a.name}`}
                title="Remove"
                className="text-muted hover:text-foreground hover:bg-surface-hover shrink-0 rounded p-0.5"
              >
                <X aria-hidden className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {problem && (
        <p className="text-[11px] text-rose-700 dark:text-rose-300">{problem}</p>
      )}
    </div>
  )
}

function FileThumb({
  name,
  mediaType,
  src
}: {
  name: string
  mediaType: string
  src?: string
}) {
  if (src && mediaType.startsWith('image/'))
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a local or signed link
      <img src={src} alt={name} className="h-8 w-8 shrink-0 rounded object-cover" />
    )
  return (
    <span className="bg-surface-hover flex h-8 w-8 shrink-0 items-center justify-center rounded">
      <FileText aria-hidden className="text-muted h-4 w-4" />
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
    <ul className="flex flex-wrap justify-end gap-1.5" aria-label="Attached files">
      {files.map((file, i) => {
        const link = links[chatFileUrl(file.fileId)]
        const image = file.type.kind === 'image'
        const body = (
          <>
            {image && link ? (
              // eslint-disable-next-line @next/next/no-img-element -- a signed link
              <img
                src={link}
                alt={file.filename}
                className="h-20 max-w-[160px] rounded-lg object-cover"
              />
            ) : (
              <span className="border-border bg-background flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs">
                <FileText aria-hidden className="text-muted h-4 w-4 shrink-0" />
                <span className="text-foreground max-w-[200px] truncate">
                  {file.filename}
                </span>
              </span>
            )}
          </>
        )
        return (
          <li key={`${file.fileId}-${i}`}>
            {link ? (
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                title={`Open ${file.filename}`}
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
