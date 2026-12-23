'use client'

import { ASSISTANT_NAME } from '@/lib/assistant/name'
import {
  deleteAssistantChat,
  listAssistantChats,
  loadAssistantChat
} from '@/app/(app)/assistant-actions'
import { Button } from '@/components/button'
import { FormAlert } from '@/components/form-alert'
import { markDataChanged } from '@/components/refresh-on-back'
import { TextArea } from '@/components/ui/field'
import { TimeAgo } from '@/components/ui/time-ago'
import { FOCUS_RING } from '@/components/ui/tone'
import {
  CHAT_FILE_ACCEPT,
  CHAT_FILE_LIMITS,
  chatFilesOf
} from '@/lib/assistant/chat-files'
import { endedOnTools, shouldContinue } from '@/lib/assistant/continue'
import { cn } from '@/lib/cn'
import { useChat } from '@ai-sdk/react'
import {
  DefaultChatTransport,
  isTextUIPart,
  isToolUIPart,
  type UIMessage
} from 'ai'
import {
  ArrowUp,
  CalendarClock,
  FileSearch,
  History,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  Paperclip,
  PenLine,
  Play,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
  type LucideIcon
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode
} from 'react'
import { browserTimeZone } from './approval-cards'
import { AssistantToolPart, changedData } from './assistant-tool-part'
import {
  AttachmentTray,
  MessageFiles,
  useAttachments
} from './chat-attachments'
import { ChatMarkdown } from './chat-markdown'

/** As the server cuts a longer one (ASSISTANT_HISTORY_LIMITS.maxUserChars). */
const MAX_QUESTION_CHARS = 4000

/** Shown in the text box once the counter appears. */
const COUNT_FROM = MAX_QUESTION_CHARS - 600

/** Ready-made first requests on an empty chat. "attach" opens the file picker. */
const STARTERS: Array<{
  text: string
  hint: string
  icon: LucideIcon
  attach?: boolean
}> = [
  {
    text: 'Write 3 LinkedIn posts for this week',
    hint: 'Ideas, writing and checks, then your approval',
    icon: PenLine
  },
  {
    text: 'What do we sell, and what does it cost?',
    hint: 'Answered from your knowledge base, with sources',
    icon: MessageSquare
  },
  {
    text: 'Schedule my approved posts',
    hint: 'You confirm each time before anything goes out',
    icon: CalendarClock
  },
  {
    text: 'Find post ideas in this file',
    hint: 'Attach a PDF or image to turn into posts',
    icon: FileSearch,
    attach: true
  }
]

export interface AssistantIdentity {
  id: string
  name: string
}

/** "Acme's", or "Acme Widgets'" for a name ending in s. */
const possessive = (name: string) => `${name}${/s$/i.test(name) ? '’' : '’s'}`

/** A random uuid: a chat's id, and its messages' (the server keeps them). */
function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const storageKey = (identityId: string) => `assistant-chat:${identityId}`

/** The page behind the panel, as the server reads it (page-context.ts). */
function currentPagePath(): string {
  return `${window.location.pathname}${window.location.search}`.slice(0, 500)
}

function storedChatId(identityId: string): string | null {
  try {
    return sessionStorage.getItem(storageKey(identityId))
  } catch {
    return null
  }
}

function storeChatId(identityId: string, chatId: string) {
  try {
    sessionStorage.setItem(storageKey(identityId), chatId)
  } catch {
    // Blocked storage: a reload starts a new chat; saved chats stay listed.
  }
}

/** The server's `{ error }` for a refused request, or the error as it came. */
function errorText(error: Error): string {
  try {
    const parsed = JSON.parse(error.message) as { error?: unknown }
    if (typeof parsed.error === 'string') return parsed.error
  } catch {
    // Not JSON: a network failure or an error from the stream.
  }
  return error.message || 'Something went wrong. Please try again.'
}

type OpenChat = { id: string; messages: UIMessage[] }

/**
 * Kavi's chat panel. Loaded on first open by AssistantDrawer
 * (assistant-launcher.tsx), which every app page mounts.
 */
export function AssistantPanel({
  identity,
  open,
  onClose
}: {
  identity: AssistantIdentity
  open: boolean
  onClose: () => void
}) {
  // The panel mounts in the browser, on first open: the tab's storage is there.
  const [stored] = useState(() => storedChatId(identity.id))
  const [chat, setChat] = useState<OpenChat | null>(() =>
    stored ? null : { id: newId(), messages: [] }
  )
  const [showHistory, setShowHistory] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loadProblem, setLoadProblem] = useState<string>()

  // The chat this tab had open, from the server; a new one if it is gone.
  useEffect(() => {
    if (!stored) return
    let live = true
    loadAssistantChat(identity.id, stored)
      .then(res => {
        if (!live) return
        setChat(
          res.success
            ? { id: stored, messages: res.messages }
            : { id: newId(), messages: [] }
        )
      })
      .catch(() => live && setChat({ id: newId(), messages: [] }))
    return () => {
      live = false
    }
  }, [identity.id, stored])

  useEffect(() => {
    if (chat) storeChatId(identity.id, chat.id)
  }, [chat, identity.id])

  const newChat = () => {
    setLoadProblem(undefined)
    setChat({ id: newId(), messages: [] })
    setShowHistory(false)
  }

  const openChat = async (chatId: string) => {
    setLoadProblem(undefined)
    if (chatId === chat?.id) {
      setShowHistory(false)
      return
    }
    const res = await loadAssistantChat(identity.id, chatId).catch(() => null)
    if (!res?.success) {
      setLoadProblem(res?.error ?? 'That chat could not be opened.')
      return
    }
    setChat({ id: chatId, messages: res.messages })
    setShowHistory(false)
  }

  return (
    <aside
      role="dialog"
      aria-label={ASSISTANT_NAME}
      hidden={!open}
      data-assistant-panel
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
      className="border-border bg-background fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l shadow-2xl sm:w-120 motion-safe:animate-[panel-in_180ms_ease-out] 2xl:shadow-none"
    >
      <header className="border-border bg-surface flex items-center gap-3 border-b px-4 py-3">
        <AssistantMark size="md" busy={busy} />
        <div className="min-w-0 flex-1">
          <h2 className="text-foreground flex items-center gap-2 text-[15px] leading-tight font-semibold">
            {ASSISTANT_NAME}
            <span className="border-brand/30 bg-brand/10 text-brand-strong rounded-md border px-1.5 py-px text-[10px] font-semibold tracking-wide uppercase">
              AI
            </span>
          </h2>
          <p className="text-muted mt-0.5 truncate text-xs" aria-live="polite">
            {busy ? (
              <span className="text-brand-strong font-medium">Working…</span>
            ) : (
              <>Content assistant · {identity.name}</>
            )}
          </p>
        </div>
        <div className="flex items-center gap-0.5">
          <HeaderButton label="New chat" onClick={newChat} disabled={busy}>
            <MessageSquarePlus aria-hidden className="h-4 w-4" />
          </HeaderButton>
          <HeaderButton
            label={showHistory ? 'Back to the chat' : 'Past chats'}
            pressed={showHistory}
            onClick={() => setShowHistory(v => !v)}
            disabled={busy}
          >
            <History aria-hidden className="h-4 w-4" />
          </HeaderButton>
          <span aria-hidden className="bg-border mx-1 h-5 w-px" />
          <HeaderButton label={`Close ${ASSISTANT_NAME}`} onClick={onClose}>
            <X aria-hidden className="h-4 w-4" />
          </HeaderButton>
        </div>
      </header>

      {showHistory && (
        <ChatHistory
          identityId={identity.id}
          currentId={chat?.id ?? null}
          problem={loadProblem}
          onOpen={id => void openChat(id)}
          onNew={newChat}
          busy={busy}
          onDeleted={id => {
            if (id === chat?.id) newChat()
          }}
        />
      )}
      <div hidden={showHistory} className="flex min-h-0 flex-1 flex-col">
        {chat ? (
          <ChatSession
            key={chat.id}
            identity={identity}
            chat={chat}
            open={open && !showHistory}
            onBusyChange={setBusy}
          />
        ) : (
          <p className="text-muted flex flex-1 items-center justify-center gap-2 p-4 text-xs">
            <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
            Opening your chat…
          </p>
        )}
      </div>
    </aside>
  )
}

/** Kavi's mark: the avatar on its answers and in the header. */
function AssistantMark({
  size = 'sm',
  busy
}: {
  size?: 'sm' | 'md' | 'lg'
  /** Shows a small live dot while Kavi works. */
  busy?: boolean
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'border-brand/30 from-brand/25 to-brand/5 text-brand-strong relative flex shrink-0 items-center justify-center border bg-linear-to-br',
        size === 'sm' && 'h-7 w-7 rounded-lg',
        size === 'md' && 'h-9 w-9 rounded-xl',
        size === 'lg' && 'h-12 w-12 rounded-2xl'
      )}
    >
      <Sparkles
        className={cn(
          size === 'sm' && 'h-3.5 w-3.5',
          size === 'md' && 'h-4 w-4',
          size === 'lg' && 'h-5 w-5'
        )}
      />
      {busy !== undefined && (
        <span className="border-surface absolute -right-0.5 -bottom-0.5 flex h-2.5 w-2.5 rounded-full border-2">
          {busy && (
            <span className="bg-brand absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 motion-reduce:animate-none" />
          )}
          <span
            className={cn(
              'relative inline-flex h-full w-full rounded-full',
              busy ? 'bg-brand' : 'bg-emerald-500'
            )}
          />
        </span>
      )}
    </span>
  )
}

function HeaderButton({
  label,
  onClick,
  disabled,
  pressed,
  children
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  pressed?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      className={cn(
        'text-muted hover:bg-surface-hover hover:text-foreground flex h-9 w-9 items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-40 sm:h-8 sm:w-8',
        FOCUS_RING,
        pressed && 'bg-surface-hover text-foreground'
      )}
    >
      {children}
    </button>
  )
}

/** The identity's saved chats: open one again, or delete it. */
function ChatHistory({
  identityId,
  currentId,
  problem,
  onOpen,
  onNew,
  busy,
  onDeleted
}: {
  identityId: string
  currentId: string | null
  problem?: string
  onOpen: (chatId: string) => void
  onNew: () => void
  /** Kavi is answering: a new chat would cut it off. */
  busy: boolean
  onDeleted: (chatId: string) => void
}) {
  const [chats, setChats] =
    useState<Array<{ id: string; title: string; updatedAt: string }>>()
  const [error, setError] = useState<string>()
  const [confirming, setConfirming] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    listAssistantChats(identityId)
      .then(res => {
        if (!live) return
        if (res.success) setChats(res.chats)
        else setError(res.error)
      })
      .catch(() => live && setError('Your chats could not be loaded.'))
    return () => {
      live = false
    }
  }, [identityId])

  const remove = async (chatId: string) => {
    setConfirming(null)
    const res = await deleteAssistantChat(identityId, chatId).catch(() => null)
    if (!res?.success) {
      setError(res?.error ?? 'That chat could not be deleted.')
      return
    }
    setChats(now => now?.filter(c => c.id !== chatId))
    onDeleted(chatId)
  }

  return (
    <div className="flex-1 overflow-y-auto px-3 py-4 text-sm">
      <div className="flex items-center justify-between gap-2 px-1 pb-3">
        <h3 className="text-foreground text-[13px] font-semibold">
          Past chats
          {chats && chats.length > 0 && (
            <span className="text-muted ml-1.5 font-normal">
              {chats.length}
            </span>
          )}
        </h3>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={onNew}
          disabled={busy}
        >
          <MessageSquarePlus aria-hidden className="h-3.5 w-3.5" />
          New chat
        </Button>
      </div>
      {(problem || error) && (
        <div className="pb-3">
          <FormAlert>{problem ?? error}</FormAlert>
        </div>
      )}
      {!chats ? (
        !error && (
          <ul className="space-y-1.5" aria-label="Loading your chats">
            {[0, 1, 2].map(i => (
              <li
                key={i}
                className="border-border bg-surface h-14 animate-pulse rounded-xl border motion-reduce:animate-none"
              />
            ))}
          </ul>
        )
      ) : chats.length === 0 ? (
        <div className="border-border text-muted flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center text-xs">
          <History aria-hidden className="h-5 w-5" />
          No saved chats yet. Each chat is saved after {ASSISTANT_NAME} answers.
        </div>
      ) : (
        <ul className="space-y-1.5">
          {chats.map(c => (
            <li key={c.id} className="group relative">
              {confirming === c.id ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs">
                  <span className="text-foreground min-w-0 truncate">
                    Delete “{c.title}”?
                  </span>
                  <span className="flex shrink-0 gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void remove(c.id)}
                      className="h-7 bg-rose-600 px-2.5 text-white hover:bg-rose-700"
                    >
                      Delete
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => setConfirming(null)}
                      className="h-7 px-2.5"
                    >
                      Keep
                    </Button>
                  </span>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => onOpen(c.id)}
                    aria-current={c.id === currentId ? 'true' : undefined}
                    className={cn(
                      'flex w-full min-w-0 items-center gap-3 rounded-xl border py-2.5 pr-11 pl-3 text-left transition-colors',
                      FOCUS_RING,
                      c.id === currentId
                        ? 'border-brand/40 bg-brand/[0.07]'
                        : 'border-border bg-surface hover:bg-surface-hover'
                    )}
                  >
                    <MessageSquare
                      aria-hidden
                      className={cn(
                        'h-4 w-4 shrink-0',
                        c.id === currentId ? 'text-brand-strong' : 'text-muted'
                      )}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="text-foreground block truncate text-[13px] font-medium">
                        {c.title}
                      </span>
                      <span className="text-muted flex items-center gap-1.5 text-[11px]">
                        <TimeAgo value={c.updatedAt} />
                        {c.id === currentId && (
                          <span className="text-brand-strong font-medium">
                            · Open now
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirming(c.id)}
                    aria-label={`Delete the chat “${c.title}”`}
                    title="Delete"
                    className={cn(
                      'text-muted absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg opacity-70 transition group-hover:opacity-100 hover:bg-rose-500/10 hover:text-rose-600 focus-visible:opacity-100 dark:hover:text-rose-400',
                      FOCUS_RING
                    )}
                  >
                    <Trash2 aria-hidden className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function ChatSession({
  identity,
  chat,
  open,
  onBusyChange
}: {
  identity: AssistantIdentity
  chat: OpenChat
  open: boolean
  onBusyChange: (busy: boolean) => void
}) {
  const router = useRouter()
  const [question, setQuestion] = useState('')
  const [transport] = useState(() => {
    const timezone = browserTimeZone()
    return new DefaultChatTransport({
      api: '/api/assistant/chat',
      // The server keeps the chat: only the newest message goes, a question
      // or the last answer with a card answered, with the page open behind
      // the panel so "this post" means something.
      prepareSendMessagesRequest: ({ messages }) => ({
        body: {
          identityId: identity.id,
          chatId: chat.id,
          message: messages.at(-1),
          timezone,
          page: { path: currentPagePath() }
        }
      })
    })
  })
  const {
    messages,
    sendMessage,
    addToolApprovalResponse,
    addToolOutput,
    stop,
    status,
    error,
    clearError
  } = useChat({
    id: `assistant-${chat.id}`,
    messages: chat.messages,
    transport,
    generateId: newId,
    sendAutomaticallyWhen: shouldContinue
  })
  const busy = status === 'submitted' || status === 'streaming'
  const files = useAttachments({ identityId: identity.id, chatId: chat.id })
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  // Calls that changed something are refreshed once; those in a chat opened
  // again were refreshed when they ran.
  const refreshed = useRef(
    new Set(
      chat.messages.flatMap(m =>
        m.parts.filter(isToolUIPart).map(p => p.toolCallId)
      )
    )
  )

  useEffect(() => {
    onBusyChange(busy)
  }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange(false), [onBusyChange])

  // A post written or approved, a website added: the page behind the chat
  // shows it without a reload.
  useEffect(() => {
    let changed = false
    for (const message of messages) {
      if (message.role !== 'assistant') continue
      for (const part of message.parts) {
        if (!isToolUIPart(part) || refreshed.current.has(part.toolCallId))
          continue
        if (!changedData(part)) continue
        refreshed.current.add(part.toolCallId)
        changed = true
      }
    }
    if (changed) {
      markDataChanged()
      router.refresh()
    }
  }, [messages, router])

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: 'end' })
  }, [open, messages, status])

  const canSend = !busy && !files.uploading
  const ask = (value: string) => {
    const trimmed = value.trim().slice(0, MAX_QUESTION_CHARS)
    const attached = files.parts
    if ((!trimmed && attached.length === 0) || !canSend) return
    clearError()
    setQuestion('')
    files.clear()
    void sendMessage(
      trimmed ? { text: trimmed, files: attached } : { files: attached }
    )
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    ask(question)
  }

  const onRespond = useCallback(
    (id: string, approved: boolean, reason?: string) =>
      void addToolApprovalResponse({ id, approved, reason }),
    [addToolApprovalResponse]
  )
  const onOutput = useCallback(
    (toolCallId: string, tool: string, output: unknown) =>
      void addToolOutput({ tool, toolCallId, output }),
    [addToolOutput]
  )

  const newest = messages.at(-1)
  // The answer used up its steps right after a tool: Kavi picks up from there.
  const canContinue = status === 'ready' && !error && endedOnTools({ messages })

  const startWith = (starter: (typeof STARTERS)[number]) => {
    if (!starter.attach) {
      ask(starter.text)
      return
    }
    // Asks for the file first: the request goes once it is attached.
    setQuestion(starter.text)
    inputRef.current?.focus()
    fileInputRef.current?.click()
  }

  const empty = !question.trim() && files.parts.length === 0
  const counting = question.length >= COUNT_FROM

  return (
    <>
      <div
        className="flex-1 overflow-y-auto px-4 py-5 text-sm"
        aria-live="polite"
        aria-busy={busy}
      >
        {messages.length === 0 ? (
          <Welcome
            name={identity.name}
            disabled={!canSend}
            onStart={startWith}
          />
        ) : (
          <div className="space-y-6">
            {messages.map(message => (
              <Message
                key={message.id}
                message={message}
                identityId={identity.id}
                chatId={chat.id}
                isNewest={message === newest}
                busy={busy}
                onRespond={onRespond}
                onOutput={onOutput}
              />
            ))}
          </div>
        )}
        {status === 'submitted' && <Thinking />}
        {canContinue && (
          <div className="border-border bg-surface mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs">
            <span className="text-muted">
              {ASSISTANT_NAME} paused after many steps.
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                clearError()
                void sendMessage()
              }}
            >
              <Play aria-hidden className="h-3.5 w-3.5" />
              Continue
            </Button>
          </div>
        )}
        {error && (
          <div className="mt-4">
            <FormAlert className="text-xs">{errorText(error)}</FormAlert>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={onSubmit}
        onDragOver={e => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={e => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null))
            setDragging(false)
        }}
        onDrop={e => {
          if (e.dataTransfer.files.length === 0) return
          e.preventDefault()
          setDragging(false)
          files.add([...e.dataTransfer.files])
        }}
        className="bg-background px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-4"
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={CHAT_FILE_ACCEPT}
          className="hidden"
          onChange={e => {
            files.add([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        <div
          className={cn(
            'border-border bg-surface relative rounded-2xl border shadow-sm transition-[border-color,box-shadow]',
            'focus-within:border-brand/60 focus-within:ring-brand/15 focus-within:ring-3',
            dragging && 'border-brand ring-brand/15 border-dashed ring-3'
          )}
        >
          {dragging && (
            <div className="bg-surface/95 text-brand-strong pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 rounded-2xl text-sm font-medium">
              <Upload aria-hidden className="h-5 w-5" />
              Drop PDFs or images here
              <span className="text-muted text-[11px] font-normal">
                Up to {CHAT_FILE_LIMITS.perMessage} files,{' '}
                {CHAT_FILE_LIMITS.maxBytes / (1024 * 1024)} MB each
              </span>
            </div>
          )}
          <AttachmentTray
            attachments={files.attachments}
            problem={files.problem}
            onRemove={files.remove}
            onRetry={files.retry}
          />
          <label htmlFor="assistant-question" className="sr-only">
            Your message
          </label>
          <TextArea
            id="assistant-question"
            ref={inputRef}
            rows={1}
            maxRows={8}
            value={question}
            maxLength={MAX_QUESTION_CHARS}
            onChange={e => setQuestion(e.target.value)}
            onPaste={e => {
              const pasted = [...e.clipboardData.files]
              if (pasted.length === 0) return
              // Text copied from Word, Excel or a slide often comes with a
              // picture of itself: paste the text, not the picture. A file
              // copied in Finder or Explorer carries only its name as text.
              const text = e.clipboardData.getData('text/plain').trim()
              const names = new Set(pasted.map(f => f.name))
              if (text && !text.split('\n').every(l => names.has(l.trim())))
                return
              e.preventDefault()
              files.add(pasted)
            }}
            onKeyDown={e => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault()
                ask(question)
              }
            }}
            placeholder={
              files.attachments.length > 0
                ? 'Say what to do with the files…'
                : `Ask ${ASSISTANT_NAME} anything, or ask for posts…`
            }
            className="border-0 bg-transparent px-3.5 pt-3 pb-1 shadow-none hover:border-0 focus:border-0 focus:ring-0"
          />
          <div className="flex items-center justify-between gap-2 px-2 pb-2">
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={
                  files.attachments.length >= CHAT_FILE_LIMITS.perMessage
                }
                aria-label="Attach a PDF or image"
                title="Attach a PDF or image"
                className={cn(
                  'text-muted hover:bg-surface-hover hover:text-foreground flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                  FOCUS_RING
                )}
              >
                <Paperclip aria-hidden className="h-4 w-4" />
                <span className="hidden sm:inline">Attach</span>
              </button>
              {files.uploading && (
                <span className="text-muted flex items-center gap-1 truncate text-[11px]">
                  <Loader2 aria-hidden className="h-3 w-3 animate-spin" />
                  Uploading…
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {counting && (
                <span
                  className={cn(
                    'text-[11px] tabular-nums',
                    question.length >= MAX_QUESTION_CHARS
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-muted'
                  )}
                  aria-live="polite"
                >
                  {question.length.toLocaleString()}/
                  {MAX_QUESTION_CHARS.toLocaleString()}
                </span>
              )}
              {busy ? (
                <button
                  type="button"
                  onClick={() => void stop()}
                  aria-label="Stop the answer"
                  title="Stop"
                  className={cn(
                    'border-border bg-surface-hover text-foreground hover:bg-border flex h-8 w-8 items-center justify-center rounded-full border transition-colors',
                    FOCUS_RING
                  )}
                >
                  <Square aria-hidden className="h-3 w-3 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={files.uploading || empty}
                  aria-label="Send"
                  title={
                    files.uploading ? 'Waiting for the files to upload' : 'Send'
                  }
                  className={cn(
                    'bg-accent text-background hover:bg-accent-hover flex h-8 w-8 items-center justify-center rounded-full transition-colors',
                    'disabled:bg-surface-hover disabled:text-muted disabled:cursor-not-allowed',
                    FOCUS_RING
                  )}
                >
                  <ArrowUp aria-hidden className="h-4 w-4" strokeWidth={2.5} />
                </button>
              )}
            </div>
          </div>
        </div>
        <p className="text-muted mt-2 flex items-center justify-center gap-1.5 text-center text-[11px]">
          <ShieldCheck aria-hidden className="h-3 w-3 shrink-0" />
          <span>
            Nothing is approved or published until you click.
            <span className="hidden sm:inline">
              {' '}
              Shift+Enter for a new line.
            </span>
          </span>
        </p>
      </form>
    </>
  )
}

/** An empty chat: what Kavi does, and a few requests to start with. */
function Welcome({
  name,
  disabled,
  onStart
}: {
  name: string
  disabled: boolean
  onStart: (starter: (typeof STARTERS)[number]) => void
}) {
  return (
    <div className="flex min-h-full flex-col justify-center gap-6 py-2">
      <div className="flex flex-col items-center text-center">
        <AssistantMark size="lg" />
        <h3 className="text-foreground mt-3 text-base font-semibold">
          How can I help {name} today?
        </h3>
        <p className="text-muted mt-1.5 max-w-sm text-xs leading-relaxed">
          I take a request all the way to published posts: I find ideas, you
          pick the ones to write, I write and check them, and you approve them
          and when they go out. I also answer questions from{' '}
          {possessive(name)} knowledge base, with links to the pages.
        </p>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {STARTERS.map(starter => {
          const Icon = starter.icon
          return (
            <li key={starter.text}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onStart(starter)}
                className={cn(
                  'group border-border bg-surface hover:border-brand/40 hover:bg-surface-hover flex h-full w-full items-start gap-2.5 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                  FOCUS_RING
                )}
              >
                <span
                  aria-hidden
                  className="bg-brand/10 text-brand-strong group-hover:bg-brand/15 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors"
                >
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <span className="min-w-0">
                  <span className="text-foreground block text-[13px] leading-snug font-medium">
                    {starter.text}
                  </span>
                  <span className="text-muted mt-0.5 block text-[11px] leading-snug">
                    {starter.hint}
                  </span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** While the answer has not started: Kavi's mark and three moving dots. */
function Thinking() {
  return (
    <div className="mt-6 flex items-center gap-2.5" role="status">
      <AssistantMark />
      <span className="border-border bg-surface flex h-8 items-center gap-1 rounded-xl border px-3">
        {[0, 150, 300].map(delay => (
          <span
            key={delay}
            aria-hidden
            className="bg-muted h-1.5 w-1.5 animate-bounce rounded-full motion-reduce:animate-none"
            style={{ animationDelay: `${delay}ms` }}
          />
        ))}
        <span className="sr-only">{ASSISTANT_NAME} is thinking…</span>
      </span>
    </div>
  )
}

function Message({
  message,
  identityId,
  chatId,
  isNewest,
  busy,
  onRespond,
  onOutput
}: {
  message: UIMessage
  identityId: string
  chatId: string
  isNewest: boolean
  busy: boolean
  onRespond: (approvalId: string, approved: boolean, reason?: string) => void
  onOutput: (toolCallId: string, tool: string, output: unknown) => void
}) {
  if (message.role === 'user') {
    const content = message.parts
      .filter(isTextUIPart)
      .map(p => p.text)
      .join('\n')
    return (
      <div className="flex flex-col items-end gap-2">
        <MessageFiles
          identityId={identityId}
          chatId={chatId}
          files={chatFilesOf(message)}
        />
        {content.trim() && (
          <p className="border-brand/25 bg-brand/10 text-foreground max-w-[85%] rounded-2xl rounded-br-md border px-3.5 py-2 leading-relaxed break-words whitespace-pre-wrap">
            {content}
          </p>
        )}
      </div>
    )
  }
  if (message.role !== 'assistant') return null
  return (
    <div>
      {/* The mark sits above the answer, so its cards get the full width. */}
      <p className="text-foreground mb-2.5 flex items-center gap-2 text-xs font-semibold">
        <AssistantMark />
        {ASSISTANT_NAME}
      </p>
      <div className="min-w-0 space-y-2.5">
        {message.parts.map((part, i) => {
          if (isTextUIPart(part))
            return part.text.trim() ? (
              <ChatMarkdown key={i} text={part.text} />
            ) : null
          if (isToolUIPart(part))
            return (
              <AssistantToolPart
                key={part.toolCallId}
                part={part}
                identityId={identityId}
                chatId={chatId}
                isNewest={isNewest}
                busy={busy}
                onRespond={onRespond}
                onOutput={onOutput}
              />
            )
          return null
        })}
      </div>
    </div>
  )
}
