'use client'

import {
  deleteAssistantChat,
  listAssistantChats
} from '@/app/(app)/assistant-actions'
import { Button } from '@/components/button'
import { FormAlert } from '@/components/form-alert'
import { TimeAgo } from '@/components/ui/time-ago'
import { FOCUS_RING } from '@/components/ui/tone'
import { ASSISTANT_NAME } from '@/lib/assistant/name'
import type { SavedChat } from '@/lib/assistant/chats'
import { cn } from '@/lib/cn'
import {
  ArrowLeft,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  Trash2
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

const DAY_MS = 86_400_000

/** The part of the list a chat falls in, by the viewer's own days. */
function dayGroup(updatedAt: string): string {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const at = new Date(updatedAt).getTime()
  if (at >= today.getTime()) return 'Today'
  if (at >= today.getTime() - DAY_MS) return 'Yesterday'
  if (at >= today.getTime() - 7 * DAY_MS) return 'Last 7 days'
  return 'Older'
}

/** The chats under their day, in the order they came (newest first). */
function byDay(chats: SavedChat[]): Array<{ day: string; chats: SavedChat[] }> {
  const groups: Array<{ day: string; chats: SavedChat[] }> = []
  for (const chat of chats) {
    const day = dayGroup(chat.updatedAt)
    const last = groups.at(-1)
    if (last?.day === day) last.chats.push(chat)
    else groups.push({ day, chats: [chat] })
  }
  return groups
}

/**
 * The identity's saved chats in Kavi's panel: open one again, or delete it.
 * Deleting asks first, under the chat itself, and keeps the list open.
 */
export function ChatHistory({
  identityId,
  open,
  currentId,
  busy,
  onOpen,
  onNew,
  onBack,
  onDeleted
}: {
  identityId: string
  /** The panel is showing: the list is read again each time it opens. */
  open: boolean
  currentId: string | null
  /** Kavi is answering: leaving its chat would cut the answer off. */
  busy: boolean
  /** Opens a chat; the problem when it could not be. */
  onOpen: (chatId: string) => Promise<string | null>
  onNew: () => void
  onBack: () => void
  onDeleted: (chatId: string) => void
}) {
  const [chats, setChats] = useState<SavedChat[]>()
  const [more, setMore] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [opening, setOpening] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteProblem, setDeleteProblem] = useState<string>()
  const [announcement, setAnnouncement] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const loads = useRef(0)

  const load = useCallback(async () => {
    const turn = ++loads.current
    const res = await listAssistantChats(identityId).catch(() => null)
    if (turn !== loads.current) return
    if (!res?.success) {
      setProblem(res?.error ?? 'Your chats could not be loaded.')
      return
    }
    setProblem(undefined)
    setChats(res.chats)
    setMore(res.more)
  }, [identityId])

  useEffect(() => {
    if (!open) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- set after the server answers
    void load()
    return () => {
      loads.current += 1
    }
  }, [open, load])

  const rowButton = (chatId: string, action: 'open' | 'delete') =>
    listRef.current?.querySelector<HTMLButtonElement>(
      `[data-chat="${chatId}"] [data-action="${action}"]`
    )

  const openOne = async (chatId: string) => {
    if (opening) return
    setProblem(undefined)
    setOpening(chatId)
    const failed = await onOpen(chatId)
    setOpening(null)
    if (!failed) return
    // Deleted in another tab, most likely: the list as it is now.
    await load()
    setProblem(failed)
  }

  const askToDelete = (chatId: string) => {
    setDeleteProblem(undefined)
    setConfirming(chatId)
  }

  const keep = (chatId: string) => {
    setConfirming(null)
    setDeleteProblem(undefined)
    rowButton(chatId, 'delete')?.focus()
  }

  const remove = async (chat: SavedChat) => {
    if (deleting) return
    setDeleting(true)
    setDeleteProblem(undefined)
    const res = await deleteAssistantChat(identityId, chat.id).catch(() => null)
    if (!res?.success) {
      setDeleting(false)
      setDeleteProblem(
        res?.error ??
          'The chat could not be deleted. Check your connection and try again.'
      )
      return
    }
    // A list being read now may still have the chat in it.
    loads.current += 1
    const at = chats?.findIndex(c => c.id === chat.id) ?? -1
    const next = chats?.[at + 1] ?? chats?.[at - 1]
    // Drawn at once, so the row focus goes to can take it.
    flushSync(() => {
      setDeleting(false)
      setConfirming(null)
      setProblem(undefined)
      setChats(now => now?.filter(c => c.id !== chat.id))
      setAnnouncement(`Deleted “${chat.title}”.`)
      onDeleted(chat.id)
    })
    // The keyboard goes on from the next chat, or the one before the last.
    ;((next && rowButton(next.id, 'open')) || headingRef.current)?.focus()
    // Older chats were left out of the list: one of them now fits.
    if (more) void load()
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm">
      <div className="border-border flex items-center gap-2 border-b px-3 py-2.5">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to the chat"
          title="Back to the chat"
          className={cn(
            'text-muted hover:bg-surface-hover hover:text-foreground flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors',
            FOCUS_RING
          )}
        >
          <ArrowLeft aria-hidden className="h-4 w-4" />
        </button>
        <h3
          ref={headingRef}
          tabIndex={-1}
          className="text-foreground flex min-w-0 flex-1 items-center gap-2 text-[13px] font-semibold outline-none"
        >
          Past chats
          {chats && chats.length > 0 && (
            <span className="bg-surface-hover text-muted rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums">
              {chats.length}
              {more && '+'}
            </span>
          )}
        </h3>
        <Button
          size="sm"
          variant="secondary"
          onClick={onNew}
          disabled={busy}
          title={busy ? `${ASSISTANT_NAME} is still answering` : undefined}
        >
          <MessageSquarePlus aria-hidden className="h-3.5 w-3.5" />
          New chat
        </Button>
      </div>

      <div ref={listRef} className="flex-1 overflow-y-auto px-3 py-3">
        <p role="status" className="sr-only">
          {announcement}
        </p>
        {problem && (
          <FormAlert className="mb-3 py-2.5 text-xs">
            {problem}
            {!chats && (
              <button
                type="button"
                onClick={() => {
                  setProblem(undefined)
                  void load()
                }}
                className={cn(
                  'ml-1.5 cursor-pointer rounded font-semibold underline underline-offset-2',
                  FOCUS_RING
                )}
              >
                Try again
              </button>
            )}
          </FormAlert>
        )}
        {busy && (
          <p className="text-muted mb-3 flex items-center gap-2 px-1 text-xs">
            <Loader2
              aria-hidden
              className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            />
            {ASSISTANT_NAME} is answering. You can open another chat when it has
            finished.
          </p>
        )}

        {!chats ? (
          !problem && (
            <ul className="space-y-1.5" aria-label="Loading your chats">
              {[0, 1, 2].map(i => (
                <li
                  key={i}
                  className="border-border bg-surface h-15 animate-pulse rounded-xl border motion-reduce:animate-none"
                />
              ))}
            </ul>
          )
        ) : chats.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-14 text-center">
            <span
              aria-hidden
              className="border-border bg-surface text-muted flex h-11 w-11 items-center justify-center rounded-2xl border"
            >
              <MessageSquare className="h-5 w-5" />
            </span>
            <p className="text-foreground mt-3 text-[13px] font-semibold">
              No past chats
            </p>
            <p className="text-muted mt-1 max-w-60 text-xs leading-relaxed">
              Each chat with {ASSISTANT_NAME} is saved here, so you can go on
              with it later.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {byDay(chats).map(group => (
              <section key={group.day} aria-label={group.day}>
                <h4 className="text-muted px-1 pb-1.5 text-[11px] font-medium">
                  {group.day}
                </h4>
                <ul className="space-y-1.5">
                  {group.chats.map(chat => (
                    <ChatRow
                      key={chat.id}
                      chat={chat}
                      current={chat.id === currentId}
                      busy={busy}
                      opening={chat.id === opening}
                      confirming={chat.id === confirming}
                      deleting={deleting && chat.id === confirming}
                      locked={deleting || opening !== null}
                      problem={deleteProblem}
                      onOpen={() => void openOne(chat.id)}
                      onAsk={() => askToDelete(chat.id)}
                      onKeep={() => keep(chat.id)}
                      onDelete={() => void remove(chat)}
                    />
                  ))}
                </ul>
              </section>
            ))}
            {more && (
              <p className="text-muted px-1 text-[11px]">
                Your newest {chats.length} chats. Delete some to see older ones.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function ChatRow({
  chat,
  current,
  busy,
  opening,
  confirming,
  deleting,
  locked,
  problem,
  onOpen,
  onAsk,
  onKeep,
  onDelete
}: {
  chat: SavedChat
  /** The chat behind the list. */
  current: boolean
  busy: boolean
  opening: boolean
  confirming: boolean
  deleting: boolean
  /** Another chat is being opened or deleted. */
  locked: boolean
  problem?: string
  onOpen: () => void
  onAsk: () => void
  onKeep: () => void
  onDelete: () => void
}) {
  const keepRef = useRef<HTMLButtonElement>(null)
  const questionRef = useRef<HTMLDivElement>(null)

  // Keep has focus first, so Enter never deletes by accident.
  useEffect(() => {
    if (!confirming) return
    keepRef.current?.focus({ preventScroll: true })
    questionRef.current?.scrollIntoView({ block: 'nearest' })
  }, [confirming])

  const answering = current && busy
  return (
    <li
      data-chat={chat.id}
      onKeyDown={e => {
        // Closes the question, not the whole panel.
        if (e.key !== 'Escape' || !confirming) return
        e.stopPropagation()
        if (!deleting) onKeep()
      }}
      className={cn(
        'overflow-hidden rounded-xl border transition-colors',
        confirming
          ? 'border-rose-500/40 bg-surface'
          : current
            ? 'border-brand/40 bg-brand/[0.07]'
            : 'border-border bg-surface hover:border-brand/40 hover:bg-surface-hover'
      )}
    >
      <div className="flex items-center">
        <button
          type="button"
          data-action="open"
          onClick={onOpen}
          disabled={locked || (busy && !current)}
          aria-current={current ? 'true' : undefined}
          className={cn(
            'flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl py-2.5 pl-3 text-left disabled:cursor-not-allowed',
            busy && !current && 'opacity-60',
            FOCUS_RING
          )}
        >
          <span
            aria-hidden
            className={cn(
              'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
              current
                ? 'bg-brand/15 text-brand-strong'
                : 'bg-surface-hover text-muted'
            )}
          >
            {opening || answering ? (
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <MessageSquare className="h-4 w-4" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span
                title={chat.title}
                className="text-foreground min-w-0 flex-1 truncate text-[13px] font-medium"
              >
                {chat.title}
              </span>
              {current && (
                <span className="bg-brand/15 text-brand-strong shrink-0 rounded-md px-1.5 py-px text-[10px] font-semibold">
                  {answering ? 'Answering' : 'Open'}
                </span>
              )}
              <TimeAgo
                value={chat.updatedAt}
                className="text-muted shrink-0 text-[11px]"
              />
            </span>
            {chat.preview && (
              <span className="text-muted mt-0.5 block truncate text-xs">
                {chat.preview}
              </span>
            )}
          </span>
        </button>
        <button
          type="button"
          data-action="delete"
          onClick={confirming ? onKeep : onAsk}
          disabled={locked || answering}
          aria-expanded={confirming}
          aria-label={`Delete the chat “${chat.title}”`}
          title={
            answering ? `${ASSISTANT_NAME} is still answering this chat` : 'Delete'
          }
          className={cn(
            'text-muted mx-1.5 flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-rose-500/10 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:text-rose-400',
            confirming && 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
            FOCUS_RING
          )}
        >
          <Trash2 aria-hidden className="h-4 w-4" />
        </button>
      </div>

      {confirming && (
        <div
          ref={questionRef}
          role="group"
          aria-label={`Delete the chat “${chat.title}”?`}
          className="border-t border-rose-500/25 bg-rose-500/[0.07] px-3 py-3"
        >
          <p className="text-foreground text-[13px] font-semibold">
            Delete this chat?
          </p>
          <p className="text-muted mt-0.5 text-xs leading-relaxed">
            Its messages and attached files are gone for good. Ideas and posts
            made in it stay.
          </p>
          {problem && (
            <p
              role="alert"
              className="mt-2 text-xs leading-relaxed text-rose-700 dark:text-rose-300"
            >
              {problem}
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <Button
              size="sm"
              onClick={onDelete}
              loading={deleting}
              className="bg-rose-600 text-white hover:bg-rose-700"
            >
              {deleting ? 'Deleting…' : problem ? 'Try again' : 'Delete chat'}
            </Button>
            <Button
              ref={keepRef}
              size="sm"
              variant="secondary"
              onClick={onKeep}
              disabled={deleting}
            >
              Keep it
            </Button>
          </div>
        </div>
      )}
    </li>
  )
}
