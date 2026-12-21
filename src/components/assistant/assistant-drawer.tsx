'use client'

import {
  deleteAssistantChat,
  listAssistantChats,
  loadAssistantChat
} from '@/app/(app)/assistant-actions'
import { Button } from '@/components/button'
import { FormAlert } from '@/components/form-alert'
import { markDataChanged } from '@/components/refresh-on-back'
import { FIELD_CLASS } from '@/components/ui/field'
import { TimeAgo } from '@/components/ui/time-ago'
import { CHAT_FILE_ACCEPT, chatFilesOf } from '@/lib/assistant/chat-files'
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
  History,
  Loader2,
  MessageSquarePlus,
  Paperclip,
  Play,
  Send,
  Sparkles,
  Square,
  Trash2,
  X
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

const STARTERS = [
  'Write 3 LinkedIn posts for this week',
  'What do we sell, and what does it cost?',
  'Schedule my approved posts'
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

const storageKey = (identityId: string) => `robin-chat:${identityId}`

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
 * Robin's chat panel. Loaded on first open by AssistantDrawer
 * (assistant-launcher.tsx), which every app page mounts.
 */
export function RobinPanel({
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
      aria-label="Robin"
      hidden={!open}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
      className="border-border bg-surface fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l shadow-2xl sm:w-[460px]"
    >
      <header className="border-border flex items-center justify-between gap-3 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-foreground flex items-center gap-2 text-sm font-semibold">
            <Sparkles aria-hidden className="text-brand h-4 w-4 shrink-0" />
            Robin
          </h2>
          <p className="text-muted truncate text-xs">
            Content assistant for {identity.name}
          </p>
        </div>
        <div className="flex items-center gap-1">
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
          <HeaderButton label="Close Robin" onClick={onClose}>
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
          <p className="text-muted flex items-center gap-2 p-4 text-xs">
            <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
            Opening your chat…
          </p>
        )}
      </div>
    </aside>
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
        'text-muted hover:bg-surface-hover hover:text-foreground rounded-lg p-1.5 transition-colors disabled:opacity-40',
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
  onDeleted
}: {
  identityId: string
  currentId: string | null
  problem?: string
  onOpen: (chatId: string) => void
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
    <div className="flex-1 overflow-y-auto px-2 py-3 text-sm">
      <h3 className="text-muted px-2 pb-2 text-xs font-medium">Past chats</h3>
      {(problem || error) && (
        <div className="px-2 pb-2">
          <FormAlert>{problem ?? error}</FormAlert>
        </div>
      )}
      {!chats ? (
        !error && (
          <p className="text-muted flex items-center gap-2 px-2 text-xs">
            <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
            Loading…
          </p>
        )
      ) : chats.length === 0 ? (
        <p className="text-muted px-2 text-xs">
          No saved chats yet. Each chat is saved after Robin answers.
        </p>
      ) : (
        <ul className="space-y-0.5">
          {chats.map(c => (
            <li key={c.id} className="group flex items-center gap-1">
              {confirming === c.id ? (
                <div className="bg-surface-hover flex flex-1 items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs">
                  <span className="min-w-0 truncate">Delete “{c.title}”?</span>
                  <span className="flex shrink-0 gap-1">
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
                      'hover:bg-surface-hover min-w-0 flex-1 rounded-lg px-2 py-1.5 text-left transition-colors',
                      c.id === currentId && 'bg-surface-hover'
                    )}
                  >
                    <span className="text-foreground block truncate">
                      {c.title}
                    </span>
                    <TimeAgo
                      value={c.updatedAt}
                      className="text-muted block text-[11px]"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirming(c.id)}
                    aria-label={`Delete the chat “${c.title}”`}
                    title="Delete"
                    className="text-muted hover:text-foreground hover:bg-surface-hover rounded-lg p-1.5 opacity-60 transition group-hover:opacity-100 focus-visible:opacity-100"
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
    id: `robin-${chat.id}`,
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
  // The answer used up its steps right after a tool: Robin picks up from there.
  const canContinue = status === 'ready' && !error && endedOnTools({ messages })

  return (
    <>
      <div
        className="flex-1 space-y-4 overflow-y-auto px-4 py-4 text-sm"
        aria-live="polite"
        aria-busy={busy}
      >
        {messages.length === 0 ? (
          <div className="space-y-3">
            <p className="text-muted text-sm leading-relaxed">
              Ask Robin for posts and it takes them all the way: it finds ideas,
              you pick the ones to write, the posts are written and checked, and
              you approve them and when they go out. It also answers
              questions from {possessive(identity.name)} knowledge base, with
              links to the pages.
            </p>
            <ul className="space-y-2">
              {STARTERS.map(starter => (
                <li key={starter}>
                  <button
                    type="button"
                    onClick={() => ask(starter)}
                    className="border-border bg-background hover:bg-surface-hover w-full rounded-xl border px-3 py-2 text-left text-sm transition-colors"
                  >
                    {starter}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          messages.map(message => (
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
          ))
        )}
        {status === 'submitted' && (
          <p className="text-muted flex items-center gap-2 text-xs">
            <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
            Thinking…
          </p>
        )}
        {canContinue && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted">Robin paused after many steps.</span>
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
        {error && <FormAlert>{errorText(error)}</FormAlert>}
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
        className={cn(
          'border-border border-t p-3',
          dragging && 'bg-surface-hover'
        )}
      >
        <AttachmentTray
          attachments={files.attachments}
          problem={files.problem}
          onRemove={files.remove}
        />
        <div className="flex items-end gap-2">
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
          <Button
            type="button"
            variant="secondary"
            onClick={() => fileInputRef.current?.click()}
            aria-label="Attach a PDF or image"
            title="Attach a PDF or image"
          >
            <Paperclip aria-hidden className="h-4 w-4" />
          </Button>
          <label htmlFor="robin-question" className="sr-only">
            Your message
          </label>
          <textarea
            id="robin-question"
            ref={inputRef}
            rows={2}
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
            placeholder="Ask Robin…"
            className={cn(FIELD_CLASS, 'max-h-36 min-h-11 flex-1 resize-none')}
          />
          {busy ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => void stop()}
              aria-label="Stop the answer"
              title="Stop"
            >
              <Square aria-hidden className="h-4 w-4" />
            </Button>
          ) : (
            <Button
              type="submit"
              disabled={
                files.uploading ||
                (!question.trim() && files.parts.length === 0)
              }
              aria-label="Send"
              title={files.uploading ? 'Waiting for the files to upload' : 'Send'}
            >
              <Send aria-hidden className="h-4 w-4" />
            </Button>
          )}
        </div>
        <p className="text-muted mt-1.5 text-[11px]">
          Enter sends, Shift+Enter starts a new line. Attach PDFs or images
          with the clip. Nothing is approved or published until you click.
        </p>
      </form>
    </>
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
      <div className="flex flex-col items-end gap-1.5">
        <MessageFiles
          identityId={identityId}
          chatId={chatId}
          files={chatFilesOf(message)}
        />
        {content.trim() && (
          <p className="bg-accent text-background max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2 whitespace-pre-wrap">
            {content}
          </p>
        )}
      </div>
    )
  }
  if (message.role !== 'assistant') return null
  return (
    <div className="space-y-2">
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
  )
}
