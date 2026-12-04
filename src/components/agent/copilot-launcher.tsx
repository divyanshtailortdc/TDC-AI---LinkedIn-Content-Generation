'use client'

import { Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import {
  CopilotDrawer,
  type CopilotIdentitySummary
} from './copilot-drawer'

export function CopilotLauncher({
  activeIdentity
}: {
  activeIdentity: CopilotIdentitySummary | null
}) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!activeIdentity) return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen(prev => !prev)
      } else if (event.key === 'Escape') {
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeIdentity])

  if (!activeIdentity) return null

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Open AI Copilot for ${activeIdentity.name}`}
        title="AI Copilot (Cmd/Ctrl+K)"
        className="bg-surface text-foreground border-border hover:bg-surface-hover focus-visible:ring-brand/50 fixed right-4 bottom-20 z-30 inline-flex h-10 items-center gap-2 rounded-full border px-3.5 text-xs font-medium shadow-[0_6px_18px_rgb(15_23_42/0.14),0_2px_6px_rgb(15_23_42/0.08)] transition-colors focus-visible:ring-4 focus-visible:outline-none"
      >
        <Sparkles className="text-brand h-4 w-4" aria-hidden />
        <span>Copilot</span>
      </button>

      <CopilotDrawer
        open={open}
        onClose={() => setOpen(false)}
        activeIdentity={activeIdentity}
      />
    </>
  )
}
