'use client'

import { ASSISTANT_NAME } from '@/lib/assistant/name'
import { Loader2, X } from 'lucide-react'
import dynamic from 'next/dynamic'
import { useEffect, useRef, useState } from 'react'
import type { AssistantIdentity } from './assistant-drawer'
import { OPEN_ASSISTANT_EVENT } from './open-assistant'

/**
 * The panel's code (the chat, its tool cards, and the AI SDK with its
 * schemas, about 110 kB compressed) is fetched on first open rather than with
 * every page: the launcher below is all a page carries until then.
 */
const AssistantPanel = dynamic(
  () => import('./assistant-drawer').then(mod => mod.AssistantPanel),
  { ssr: false, loading: () => <PanelLoading /> }
)

/** The panel's frame while its code arrives, at the size it opens at. */
function PanelLoading() {
  return (
    <aside
      role="dialog"
      aria-label={ASSISTANT_NAME}
      aria-busy="true"
      data-assistant-panel
      className="border-border bg-background fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l shadow-2xl sm:w-120 2xl:shadow-none"
    >
      <div className="border-border bg-surface flex h-[61px] items-center justify-end border-b px-4">
        <X aria-hidden className="text-muted h-4 w-4" />
      </div>
      <div className="text-muted flex flex-1 items-center justify-center gap-2 text-sm">
        <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
        Opening {ASSISTANT_NAME}…
      </div>
    </aside>
  )
}

/**
 * The assistant, on every app page: a panel at the side that takes a request to
 * published posts through the app's pipeline, and answers from the
 * identity's knowledge base (src/lib/assistant/agent.ts). Opened from the
 * help button's row (openAssistant). Chats are saved on the server after
 * every reply; the tab remembers which one is open, per identity.
 */
export function AssistantDrawer({ identity }: { identity: AssistantIdentity }) {
  const [open, setOpen] = useState(false)
  // Mounted on first open and kept, so an answer (or a run being followed)
  // goes on while the panel is closed.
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
  return <AssistantPanel identity={identity} open={open} onClose={close} />
}
