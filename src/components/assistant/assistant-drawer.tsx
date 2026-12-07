'use client'

import { Button } from '@/components/button'
import { FormAlert } from '@/components/form-alert'
import { markDataChanged } from '@/components/refresh-on-back'
import { FIELD_CLASS } from '@/components/ui/field'
import { cn } from '@/lib/cn'
import { useChat } from '@ai-sdk/react'
import {
  DefaultChatTransport,
  isTextUIPart,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage
} from 'ai'
import {
  Loader2,
  MessageSquarePlus,
  Send,
  Sparkles,
  Square,
  X
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AssistantToolPart, changedKnowledge } from './assistant-tool-part'
import { ChatMarkdown } from './chat-markdown'
import { OPEN_ASSISTANT_EVENT } from './open-assistant'

/** As the server cuts a longer one (ASSISTANT_HISTORY_LIMITS.maxUserChars). */
const MAX_QUESTION_CHARS = 4000
/** A conversation kept for this tab is dropped when it grows past this. */
const MAX_STORED_CHARS = 400_000

const STARTERS = [
  'What do we sell, and what does it cost?',
  'What changed on our website recently?',
  'Which websites do you read, and when were they last read?'
]

export interface AssistantIdentity {
  id: string
  name: string
}

/**
 * The knowledge chat, on every app page: a panel at the side that answers
 * from the identity's knowledge base and changes the websites it reads
 * (src/lib/knowledge/assistant.ts). Opened from the help button's row. The
 * conversation stays with the browser tab (sessionStorage), per identity,
 * and is sent to /api/assistant/chat with each message.
 */
export function AssistantDrawer({ identity }: { identity: AssistantIdentity }) {
  const [open, setOpen] = useState(false)
  // Mounted on first open and kept, so an answer goes on streaming while
  // the panel is closed.
  const [started, setStarted] = useState(false)
  const returnFocus = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const onOpen = () => {
      returnFocus.current = document.activeElement as HTMLElement | null
      setStarted(true)
      setOpen(true)
    }
    window.addEventListener(OPEN_ASSISTANT_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_ASSISTANT_EVENT, onOpen)
  }, [])

  const close = () => {
    setOpen(false)
    returnFocus.current?.focus?.()
  }

  if (!started) return null
  return <ChatPanel identity={identity} open={open} onClose={close} />
}

/** "Acme's", or "Acme Widgets'" for a name ending in s. */
const possessive = (name: string) => `${name}${/s$/i.test(name) ? '’' : '’s'}`

const storageKey = (identityId: string) => `knowledge-chat:${identityId}`

function storedMessages(identityId: string): UIMessage[] {
  try {
    const raw = sessionStorage.getItem(storageKey(identityId))
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? (parsed as UIMessage[]) : []
  } catch {
    return []
  }
}

function storeMessages(identityId: string, messages: UIMessage[]) {
  try {
    const json = JSON.stringify(messages)
    if (messages.length === 0 || json.length > MAX_STORED_CHARS)
      sessionStorage.removeItem(storageKey(identityId))
    else sessionStorage.setItem(storageKey(identityId), json)
  } catch {
    // Storage full or blocked: the chat still works, it just is not kept.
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

function ChatPanel({
  identity,
  open,
  onClose
}: {
  identity: AssistantIdentity
  open: boolean
  onClose: () => void
}) {
  const router = useRouter()
  const [question, setQuestion] = useState('')
  const [initialMessages] = useState(() => storedMessages(identity.id))
  const [transport] = useState(
    () =>
      new DefaultChatTransport({
        api: '/api/assistant/chat',
        prepareSendMessagesRequest: ({ messages }) => ({
          body: { identityId: identity.id, messages }
        })
      })
  )
  const {
    messages,
    setMessages,
    sendMessage,
    addToolApprovalResponse,
    stop,
    status,
    error,
    clearError
  } = useChat({
    id: `knowledge-chat-${identity.id}`,
    messages: initialMessages,
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses
  })
  const busy = status === 'submitted' || status === 'streaming'
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const refreshed = useRef(new Set<string>())

  // Keep the conversation for this tab once an answer is complete.
  useEffect(() => {
    if (!busy) storeMessages(identity.id, messages)
  }, [busy, identity.id, messages])

  // A website added, re-read, changed or removed: the page behind the chat
  // shows it (the Websites view, say) without a reload.
  useEffect(() => {
    let changed = false
    for (const message of messages) {
      if (message.role !== 'assistant') continue
      for (const part of message.parts) {
        if (!isToolUIPart(part) || refreshed.current.has(part.toolCallId))
          continue
        if (!changedKnowledge(part)) continue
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

  const ask = (text: string) => {
    const trimmed = text.trim().slice(0, MAX_QUESTION_CHARS)
    if (!trimmed || busy) return
    clearError()
    setQuestion('')
    void sendMessage({ text: trimmed })
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    ask(question)
  }

  const newChat = () => {
    if (busy) void stop()
    clearError()
    setMessages([])
    refreshed.current.clear()
    inputRef.current?.focus()
  }

  const newest = messages.at(-1)

  return (
    <aside
      role="dialog"
      aria-label="Knowledge chat"
      hidden={!open}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
      className="border-border bg-surface fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l shadow-2xl sm:w-[440px]"
    >
      <header className="border-border flex items-center justify-between gap-3 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-foreground flex items-center gap-2 text-sm font-semibold">
            <Sparkles aria-hidden className="text-brand h-4 w-4 shrink-0" />
            Knowledge chat
          </h2>
          <p className="text-muted truncate text-xs">
            Answers from {possessive(identity.name)} knowledge base
          </p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={newChat}
            disabled={messages.length === 0}
            title="New chat"
            aria-label="New chat"
            className="text-muted hover:bg-surface-hover hover:text-foreground rounded-lg p-1.5 transition-colors disabled:opacity-40"
          >
            <MessageSquarePlus aria-hidden className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            aria-label="Close the knowledge chat"
            className="text-muted hover:bg-surface-hover hover:text-foreground rounded-lg p-1.5 transition-colors"
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div
        className="flex-1 space-y-4 overflow-y-auto px-4 py-4 text-sm"
        aria-live="polite"
        aria-busy={busy}
      >
        {messages.length === 0 ? (
          <div className="space-y-3">
            <p className="text-muted text-sm leading-relaxed">
              Ask about {identity.name}: its products, prices, customers and
              news, as its websites and saved pages tell it. Each answer links
              the pages it used. You can also ask to add, read again or remove a
              website.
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
              isNewest={message === newest}
              busy={busy}
              onRespond={(id, approved) =>
                void addToolApprovalResponse({ id, approved })
              }
            />
          ))
        )}
        {status === 'submitted' && (
          <p className="text-muted flex items-center gap-2 text-xs">
            <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
            Thinking…
          </p>
        )}
        {error && <FormAlert>{errorText(error)}</FormAlert>}
        <div ref={endRef} />
      </div>

      <form onSubmit={onSubmit} className="border-border border-t p-3">
        <div className="flex items-end gap-2">
          <label htmlFor="knowledge-chat-question" className="sr-only">
            Your question
          </label>
          <textarea
            id="knowledge-chat-question"
            ref={inputRef}
            rows={2}
            value={question}
            maxLength={MAX_QUESTION_CHARS}
            onChange={e => setQuestion(e.target.value)}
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
            placeholder="Ask a question…"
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
              disabled={!question.trim()}
              aria-label="Send"
              title="Send"
            >
              <Send aria-hidden className="h-4 w-4" />
            </Button>
          )}
        </div>
        <p className="text-muted mt-1.5 text-[11px]">
          Enter sends, Shift+Enter starts a new line. Check important facts on
          the linked page.
        </p>
      </form>
    </aside>
  )
}

function Message({
  message,
  isNewest,
  busy,
  onRespond
}: {
  message: UIMessage
  isNewest: boolean
  busy: boolean
  onRespond: (approvalId: string, approved: boolean) => void
}) {
  if (message.role === 'user') {
    const text = message.parts
      .filter(isTextUIPart)
      .map(p => p.text)
      .join('\n')
    return (
      <div className="flex justify-end">
        <p className="bg-accent text-background max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2 whitespace-pre-wrap">
          {text}
        </p>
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
              canRespond={isNewest && !busy}
              onRespond={onRespond}
            />
          )
        return null
      })}
    </div>
  )
}
