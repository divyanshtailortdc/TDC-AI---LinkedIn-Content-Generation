'use client'

import { Button } from '@/components/button'
import { markDataChanged } from '@/components/refresh-on-back'
import { useChat } from '@ai-sdk/react'
import {
  DefaultChatTransport,
  isTextUIPart,
  isToolUIPart,
  getToolName,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage
} from 'ai'
import {
  AlertCircle,
  Loader2,
  MessageSquarePlus,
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
  useMemo,
  useRef,
  useState,
  type FormEvent
} from 'react'
import { CopilotToolPart } from './copilot-cards'

export interface CopilotIdentitySummary {
  id: string
  name: string
  handle: string
  accountType: string
}

interface ThreadListItem {
  id: string
  title: string
  lastMessageAt: string
}

const MUTATING_TOOLS = new Set([
  'saveGoal',
  'deleteGoal',
  'startIdeationRun',
  'stopIdeationRun',
  'decideIdeas',
  'deleteIdeas',
  'startDrafting',
  'updatePostText',
  'regeneratePost',
  'regeneratePostMedia',
  'addPlatformVersion',
  'approvePost',
  'planPostSchedule',
  'publishOrSchedulePost',
  'cancelPublication',
  'deletePost'
])

const STARTER_PROMPTS = [
  'Summarize my goals, active posts, and buffer connections.',
  'Suggest goals for this brand and start a new ideation run.',
  'Show proposed ideas ranked by goal fit so we can pick winners.',
  'Review my posts awaiting approval and fix any lint warnings.'
]

export function CopilotDrawer({
  open,
  onClose,
  activeIdentity
}: {
  open: boolean
  onClose: () => void
  activeIdentity: CopilotIdentitySummary
}) {
  const router = useRouter()
  const [threads, setThreads] = useState<ThreadListItem[]>([])
  const [threadsLoaded, setThreadsLoaded] = useState(false)
  const [loadingThread, setLoadingThread] = useState(false)
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null)
  const [inputValue, setInputValue] = useState('')
  const [uiError, setUiError] = useState<string | null>(null)

  const threadIdRef = useRef<string | null>(null)
  const refreshedToolCallsRef = useRef<Set<string>>(new Set())
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    threadIdRef.current = activeThreadId
  }, [activeThreadId])

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/agent/chat',
        body: {
          threadId: activeThreadId,
          accountId: activeIdentity.id
        }
      }),
    [activeIdentity.id, activeThreadId]
  )

  const {
    messages,
    setMessages,
    sendMessage,
    addToolApprovalResponse,
    stop,
    status,
    error
  } = useChat({
    id: `copilot-${activeIdentity.id}`,
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses
  })

  const isStreaming = status === 'submitted' || status === 'streaming'

  const loadThreadMessages = useCallback(
    async (threadId: string) => {
      setLoadingThread(true)
      setUiError(null)
      try {
        const res = await fetch(
          `/api/agent/threads/${encodeURIComponent(threadId)}?accountId=${encodeURIComponent(activeIdentity.id)}`
        )
        if (!res.ok) {
          throw new Error('Could not load chat history.')
        }
        const data = (await res.json()) as { messages: UIMessage[] }
        threadIdRef.current = threadId
        setActiveThreadId(threadId)
        setMessages(data.messages ?? [])
      } catch (err) {
        setUiError(
          err instanceof Error ? err.message : 'Could not load chat thread.'
        )
      } finally {
        setLoadingThread(false)
      }
    },
    [activeIdentity.id, setMessages]
  )

  useEffect(() => {
    if (!open || threadsLoaded) return
    let active = true
    ;(async () => {
      try {
        const res = await fetch(
          `/api/agent/threads?accountId=${encodeURIComponent(activeIdentity.id)}`
        )
        if (!res.ok || !active) return
        const data = (await res.json()) as { threads: ThreadListItem[] }
        if (!active) return
        setThreads(data.threads ?? [])
        setThreadsLoaded(true)
        const latest = data.threads?.[0]
        if (latest && messages.length === 0) {
          await loadThreadMessages(latest.id)
        }
      } catch {
        setThreadsLoaded(true)
      }
    })()
    return () => {
      active = false
    }
  }, [
    open,
    threadsLoaded,
    activeIdentity.id,
    messages.length,
    loadThreadMessages
  ])

  const triggerPageRefresh = useCallback(() => {
    markDataChanged()
    router.refresh()
  }, [router])

  // Refresh underlying App Router views once when a mutating tool succeeds
  useEffect(() => {
    let mutated = false
    for (const msg of messages) {
      if (msg.role !== 'assistant') continue
      for (const part of msg.parts) {
        if (!isToolUIPart(part) || part.state !== 'output-available') continue
        const toolName = getToolName(part)
        if (!MUTATING_TOOLS.has(toolName)) continue
        if (refreshedToolCallsRef.current.has(part.toolCallId)) continue
        const output = part.output as { ok?: boolean } | undefined
        if (output && output.ok === true) {
          refreshedToolCallsRef.current.add(part.toolCallId)
          mutated = true
        }
      }
    }
    if (mutated) {
      triggerPageRefresh()
    }
  }, [messages, triggerPageRefresh])

  useEffect(() => {
    if (!open) return
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [open, messages.length, status])

  const handleNewChat = () => {
    if (isStreaming) stop()
    threadIdRef.current = null
    setActiveThreadId(null)
    setMessages([])
    setUiError(null)
  }

  const handleDeleteCurrentThread = async () => {
    if (!activeThreadId || isStreaming) return
    const deletingId = activeThreadId
    await fetch(
      `/api/agent/threads/${encodeURIComponent(deletingId)}?accountId=${encodeURIComponent(activeIdentity.id)}`,
      { method: 'DELETE' }
    ).catch(() => {})
    const remaining = threads.filter(t => t.id !== deletingId)
    setThreads(remaining)
    handleNewChat()
    if (remaining[0]) {
      void loadThreadMessages(remaining[0].id)
    }
  }

  const ensureThreadAndSend = async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || isStreaming) return
    setUiError(null)

    let targetThreadId = threadIdRef.current
    if (!targetThreadId) {
      try {
        const res = await fetch('/api/agent/threads', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accountId: activeIdentity.id,
            title: trimmed.slice(0, 72)
          })
        })
        if (!res.ok) {
          throw new Error('Could not start a new chat thread.')
        }
        const data = (await res.json()) as { thread: ThreadListItem }
        targetThreadId = data.thread.id
        threadIdRef.current = targetThreadId
        setActiveThreadId(targetThreadId)
        setThreads(prev => [data.thread, ...prev])
      } catch (err) {
        setUiError(
          err instanceof Error ? err.message : 'Failed to create thread.'
        )
        return
      }
    }

    setInputValue('')
    await sendMessage(
      { text: trimmed },
      {
        body: {
          threadId: targetThreadId,
          accountId: activeIdentity.id
        }
      }
    )
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    void ensureThreadAndSend(inputValue)
  }

  const handleApprovalResponse = useCallback(
    (approvalId: string, approved: boolean, reason?: string) => {
      void addToolApprovalResponse({
        id: approvalId,
        approved,
        reason
      })
    },
    [addToolApprovalResponse]
  )

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/25 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="TDC AI Copilot"
      onClick={onClose}
    >
      <aside
        className="border-border bg-surface flex h-full w-full flex-col border-l shadow-2xl sm:w-[460px] lg:w-[500px]"
        onClick={e => e.stopPropagation()}
      >
        <header className="border-border flex items-center justify-between gap-3 border-b px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="text-brand h-4 w-4 shrink-0" />
              <h2 className="truncate text-sm font-semibold">TDC Copilot</h2>
            </div>
            <p className="text-muted truncate text-xs">
              Scoped to {activeIdentity.name} ({activeIdentity.handle})
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {threads.length > 0 ? (
              <select
                aria-label="Select chat thread"
                value={activeThreadId ?? ''}
                onChange={e => {
                  const id = e.target.value
                  if (id) void loadThreadMessages(id)
                }}
                disabled={isStreaming}
                className="border-border bg-background text-foreground max-w-[140px] truncate rounded-lg border px-2 py-1 text-xs"
              >
                {!activeThreadId ? <option value="">New chat</option> : null}
                {threads.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            ) : null}
            <button
              type="button"
              onClick={handleNewChat}
              title="New chat"
              aria-label="New chat"
              className="hover:bg-surface-hover text-muted hover:text-foreground rounded-lg p-1.5 transition-colors"
            >
              <MessageSquarePlus className="h-4 w-4" />
            </button>
            {activeThreadId ? (
              <button
                type="button"
                onClick={handleDeleteCurrentThread}
                disabled={isStreaming}
                title="Archive thread"
                aria-label="Archive thread"
                className="hover:bg-surface-hover text-muted hover:text-danger rounded-lg p-1.5 transition-colors disabled:opacity-40"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Copilot"
              className="hover:bg-surface-hover text-muted hover:text-foreground rounded-lg p-1.5 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {loadingThread ? (
            <div className="text-muted flex items-center justify-center gap-2 py-12 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Loading conversation...</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="space-y-4 py-4">
              <div className="border-border bg-surface-subtle rounded-xl border p-4">
                <p className="text-sm font-medium">
                  Identity-aware Assistant for {activeIdentity.name}
                </p>
                <p className="text-muted mt-1 text-xs leading-relaxed">
                  Ask me to manage goals, start ideation runs, shortlist ideas,
                  draft or rewrite posts, verify platform limits, and confirm
                  Buffer scheduling.
                </p>
              </div>
              <div className="space-y-2">
                <p className="text-muted text-xs font-medium uppercase tracking-wide">
                  Suggested actions
                </p>
                {STARTER_PROMPTS.map(prompt => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void ensureThreadAndSend(prompt)}
                    className="border-border bg-surface hover:bg-surface-hover block w-full rounded-xl border px-3 py-2.5 text-left text-xs transition-colors"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map(msg => (
              <div
                key={msg.id}
                className={
                  msg.role === 'user' ? 'flex justify-end' : 'flex justify-start'
                }
              >
                <div
                  className={
                    msg.role === 'user'
                      ? 'bg-accent text-background max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2.5 text-sm whitespace-pre-wrap'
                      : 'border-border bg-surface max-w-[95%] rounded-2xl rounded-bl-sm border px-3.5 py-2.5 text-sm shadow-xs'
                  }
                >
                  {msg.parts.map((part, idx) => {
                    if (isTextUIPart(part)) {
                      if (!part.text) return null
                      return (
                        <div
                          key={idx}
                          className="leading-relaxed whitespace-pre-wrap"
                        >
                          {part.text}
                        </div>
                      )
                    }
                    if (isToolUIPart(part)) {
                      return (
                        <CopilotToolPart
                          key={part.toolCallId || idx}
                          part={part}
                          accountId={activeIdentity.id}
                          onRespondApproval={handleApprovalResponse}
                          onDataMutated={triggerPageRefresh}
                        />
                      )
                    }
                    return null
                  })}
                </div>
              </div>
            ))
          )}

          {isStreaming ? (
            <div className="text-muted flex items-center gap-2 text-xs">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Working...</span>
            </div>
          ) : null}

          {uiError || error ? (
            <div className="border-danger/40 bg-danger/5 text-danger flex items-start gap-2 rounded-xl border p-3 text-xs">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{uiError || error?.message}</span>
            </div>
          ) : null}

          <div ref={endRef} />
        </div>

        <form
          onSubmit={handleSubmit}
          className="border-border bg-surface border-t p-3"
        >
          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={inputValue}
              onChange={e => setInputValue(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void ensureThreadAndSend(inputValue)
                }
              }}
              placeholder={`Ask Copilot about ${activeIdentity.name}...`}
              disabled={isStreaming}
              className="border-border bg-background text-foreground placeholder:text-muted focus:border-brand max-h-36 min-h-[44px] flex-1 resize-none rounded-xl border px-3 py-2 text-sm focus:outline-none disabled:opacity-60"
            />
            {isStreaming ? (
              <Button
                type="button"
                variant="secondary"
                size="md"
                onClick={stop}
                aria-label="Stop response"
              >
                <Square className="h-4 w-4" />
              </Button>
            ) : (
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={!inputValue.trim()}
                aria-label="Send message"
              >
                <Send className="h-4 w-4" />
              </Button>
            )}
          </div>
          <p className="text-muted mt-1.5 text-[11px]">
            Cmd/Ctrl+K toggles Copilot · Enter to send, Shift+Enter for new line
          </p>
        </form>
      </aside>
    </div>
  )
}
