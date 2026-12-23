'use client'

import { ASSISTANT_NAME } from '@/lib/assistant/name'
import { switchIdentity } from '@/app/(app)/identity/actions'
import { useSetupSteps } from '@/components/account-setup/setup-frame'
import { openAssistant } from '@/components/assistant/open-assistant'
import { markDataChanged } from '@/components/refresh-on-back'
import { showToast } from '@/components/toast-notification'
import { BRAND_THEME_PATH } from '@/lib/brand/theme-path'
import { cn } from '@/lib/cn'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import {
  IDENTITIES_PATH,
  IDENTITY_PATH,
  LEARNING_PATH,
  NEW_IDENTITY_PATH
} from '@/lib/identity-path'
import { pathAfterSwitch } from '@/lib/identity-switch-path'
import { PERFORMANCE_PATH } from '@/lib/performance/path'
import { PUBLISHED_PATH } from '@/lib/published-content'
import {
  CONFIGURATIONS_SETTINGS_PATH,
  INTEGRATIONS_SETTINGS_PATH,
  SECURITY_SETTINGS_PATH,
  THEME_SETTINGS_PATH
} from '@/lib/settings-path'
import {
  ArrowLeftRight,
  BookOpenText,
  CalendarDays,
  Clapperboard,
  CornerDownLeft,
  FileQuestion,
  GraduationCap,
  ImagePlus,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Lightbulb,
  type LucideIcon,
  MessageSquareText,
  Moon,
  Palette,
  Plug,
  Plus,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Sun,
  SunMoon,
  TrendingUp,
  Users,
  WandSparkles
} from 'lucide-react'
import { useTheme } from 'next-themes'
import { useRouter } from 'next/navigation'
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition
} from 'react'

/** Opens the palette from anywhere, such as the sidebar's Search button. */
export const OPEN_PALETTE_EVENT = 'command-palette:open'

export function openCommandPalette() {
  window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))
}

/** ⌘K on a Mac, Ctrl K elsewhere; empty until mounted (no navigator on the server). */
export function usePaletteShortcutLabel(): string {
  const mounted = useHasMounted()
  if (!mounted) return ''
  return /Mac|iPhone|iPad/.test(window.navigator.userAgent) ? '⌘K' : 'Ctrl K'
}

type Group = 'Create' | 'Go to' | 'Account setup' | 'Settings' | 'Identity'

type Command = {
  id: string
  label: string
  group: Group
  icon: LucideIcon
  /** Other words it is found by. */
  keywords?: string
  /** Runs it; the palette closes first. */
  run: () => void
}

const GROUP_ORDER: Group[] = ['Create', 'Go to', 'Account setup', 'Identity', 'Settings']

export type PaletteIdentity = { id: string; name: string }

/**
 * The app's command palette: ⌘K (Ctrl+K) on any page lists every page and
 * the ways to make something, filtered as you type, and switches identity or
 * theme. Keyboard first: arrows move, Enter runs, Escape closes.
 */
export function CommandPalette({
  identities,
  activeIdentityId,
  aiCapable
}: {
  identities: PaletteIdentity[]
  activeIdentityId: string | null
  /** AI keys are set: Generate ideas and Kavi are offered. */
  aiCapable: boolean
}) {
  const [open, setOpen] = useState(false)
  const openRef = useRef(false)
  const returnFocus = useRef<HTMLElement | null>(null)

  const close = useCallback(() => {
    openRef.current = false
    setOpen(false)
    returnFocus.current?.focus?.()
  }, [])

  useEffect(() => {
    const show = () => {
      if (openRef.current) return
      openRef.current = true
      returnFocus.current = document.activeElement as HTMLElement | null
      setOpen(true)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (openRef.current) close()
        else show()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener(OPEN_PALETTE_EVENT, show)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener(OPEN_PALETTE_EVENT, show)
    }
  }, [close])

  if (!open) return null
  return (
    <PaletteDialog
      identities={identities}
      activeIdentityId={activeIdentityId}
      aiCapable={aiCapable}
      onClose={close}
    />
  )
}

function useCommands({
  identities,
  activeIdentityId,
  aiCapable
}: {
  identities: PaletteIdentity[]
  activeIdentityId: string | null
  aiCapable: boolean
}): Command[] {
  const router = useRouter()
  const { resolvedTheme, setTheme } = useTheme()
  const [, startTransition] = useTransition()
  // Setup steps of AI features turned off in Settings → Configurations are left out.
  const setupSteps = useSetupSteps()

  return useMemo(() => {
    const go = (href: string) => () => router.push(href)
    const hasIdentity = activeIdentityId !== null
    const commands: Command[] = []

    if (aiCapable && hasIdentity) {
      commands.push({
        id: 'create-ideas',
        label: 'Generate ideas',
        group: 'Create',
        icon: WandSparkles,
        keywords: 'run research new ideas',
        run: go('/ideas?generate=1')
      })
    }
    commands.push(
      {
        id: 'create-media',
        label: 'Post from a photo or video',
        group: 'Create',
        icon: ImagePlus,
        keywords: 'new post upload image media',
        run: go('/posts/new')
      },
      {
        id: 'create-short',
        label: 'Short video',
        group: 'Create',
        icon: Clapperboard,
        keywords: 'reel short clip video edit',
        run: go('/posts/new/short-video')
      },
      {
        id: 'create-blog',
        label: 'Blog or article',
        group: 'Create',
        icon: SquarePen,
        keywords: 'new blog article seo write',
        run: go('/blogs/new')
      }
    )
    if (aiCapable && hasIdentity) {
      commands.push({
        id: 'ask-assistant',
        label: `Ask ${ASSISTANT_NAME}`,
        group: 'Create',
        icon: Sparkles,
        keywords: 'assistant chat help ai robin',
        run: openAssistant
      })
    }

    const pages: Array<[string, string, LucideIcon, string?]> = [
      ['Dashboard', '/', LayoutDashboard, 'home'],
      ['Ideas', '/ideas', Lightbulb],
      ['Ideas to review', '/ideas?status=proposed', Lightbulb, 'approve proposed'],
      ['Social Media Posts', '/posts', MessageSquareText, 'drafts'],
      ['Posts awaiting review', '/posts?status=awaiting_review', Inbox, 'approve'],
      ['Blogs & Articles', '/blogs', BookOpenText],
      ['Schedule', '/schedule', CalendarDays, 'calendar plan'],
      ['Published Content', PUBLISHED_PATH, Send, 'posted live'],
      ['Performance', PERFORMANCE_PATH, TrendingUp, 'results analytics engagement insights what works'],
      ['Run Details', '/runs', WandSparkles, 'runs history cost']
    ]
    for (const [label, href, icon, keywords] of pages) {
      commands.push({ id: `go-${href}`, label, group: 'Go to', icon, keywords, run: go(href) })
    }
    commands.push({
      id: 'go-docs',
      label: 'Help & documentation',
      group: 'Go to',
      icon: FileQuestion,
      keywords: 'docs guide how',
      run: () => window.open('/docs', '_blank', 'noopener')
    })

    for (const step of setupSteps) {
      commands.push({
        id: `setup-${step.key}`,
        label: step.label,
        group: 'Account setup',
        icon: step.icon,
        keywords: `identity setup ${step.title}`,
        run: go(`${IDENTITY_PATH}${step.path}`)
      })
    }
    commands.push(
      {
        id: 'setup-brand',
        label: 'Brand Theme',
        group: 'Account setup',
        icon: Palette,
        keywords: 'colours colors logo fonts',
        run: go(BRAND_THEME_PATH)
      },
      {
        id: 'setup-learning',
        label: 'Learned Preferences',
        group: 'Account setup',
        icon: GraduationCap,
        keywords: 'learning writing style',
        run: go(LEARNING_PATH)
      }
    )

    for (const identity of identities) {
      if (identity.id === activeIdentityId) continue
      commands.push({
        id: `identity-${identity.id}`,
        label: `Switch to ${identity.name}`,
        group: 'Identity',
        icon: ArrowLeftRight,
        keywords: 'identity account brand change',
        run: () =>
          startTransition(async () => {
            const res = await switchIdentity(identity.id)
            if (!res.success) {
              showToast({ type: 'error', title: 'Could not switch', message: res.error })
              return
            }
            markDataChanged()
            // A page of the old identity's item opens its list instead.
            const next = pathAfterSwitch(window.location.pathname, window.location.search)
            if (next) router.push(next)
            router.refresh()
          })
      })
    }
    commands.push(
      {
        id: 'identity-all',
        label: 'All identities',
        group: 'Identity',
        icon: Users,
        keywords: 'manage identities accounts',
        run: go(IDENTITIES_PATH)
      },
      {
        id: 'identity-new',
        label: 'New identity',
        group: 'Identity',
        icon: Plus,
        keywords: 'create add identity account brand',
        run: go(NEW_IDENTITY_PATH)
      }
    )

    const dark = resolvedTheme === 'dark'
    commands.push(
      {
        id: 'theme-toggle',
        label: dark ? 'Switch to light theme' : 'Switch to dark theme',
        group: 'Settings',
        icon: dark ? Sun : Moon,
        keywords: 'theme dark light mode appearance',
        run: () => setTheme(dark ? 'light' : 'dark')
      },
      {
        id: 'settings-integrations',
        label: 'Integrations',
        group: 'Settings',
        icon: Plug,
        keywords: 'settings buffer connect publishing linkedin',
        run: go(INTEGRATIONS_SETTINGS_PATH)
      },
      {
        id: 'settings-configurations',
        label: 'Configurations',
        group: 'Settings',
        icon: SlidersHorizontal,
        keywords:
          'settings ai skills features competitor analysis intelligence gap finder trend humanization enable disable',
        run: go(CONFIGURATIONS_SETTINGS_PATH)
      },
      {
        id: 'settings-security',
        label: 'Security',
        group: 'Settings',
        icon: KeyRound,
        keywords: 'settings password passkey sign in',
        run: go(SECURITY_SETTINGS_PATH)
      },
      {
        id: 'settings-theme',
        label: 'Theme settings',
        group: 'Settings',
        icon: SunMoon,
        keywords: 'settings appearance',
        run: go(THEME_SETTINGS_PATH)
      }
    )
    return commands
  }, [aiCapable, activeIdentityId, identities, resolvedTheme, router, setTheme, setupSteps])
}

/** Every typed word is in the command's words; labels that start with it first. */
function filterCommands(commands: Command[], query: string): Command[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return commands
  const q = query.trim().toLowerCase()
  return commands
    .filter(command => {
      const text = `${command.label} ${command.group} ${command.keywords ?? ''}`.toLowerCase()
      return words.every(word => text.includes(word))
    })
    .map((command, index) => {
      const label = command.label.toLowerCase()
      const rank = label.startsWith(q) ? 0 : label.includes(q) ? 1 : 2
      return { command, rank, index }
    })
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ command }) => command)
}

function PaletteDialog({
  identities,
  activeIdentityId,
  aiCapable,
  onClose
}: {
  identities: PaletteIdentity[]
  activeIdentityId: string | null
  aiCapable: boolean
  onClose: () => void
}) {
  const commands = useCommands({ identities, activeIdentityId, aiCapable })
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)
  const baseId = useId()

  const results = useMemo(() => filterCommands(commands, query), [commands, query])
  // While searching, best matches first; otherwise in their groups.
  const ordered = useMemo(
    () =>
      query.trim()
        ? results
        : GROUP_ORDER.flatMap(group => results.filter(c => c.group === group)),
    [query, results]
  )
  const active = ordered[Math.min(activeIndex, ordered.length - 1)]

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, query])

  const runCommand = (command: Command) => {
    onClose()
    command.run()
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (ordered.length === 0) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActiveIndex(index => (Math.min(index, ordered.length - 1) + step + ordered.length) % ordered.length)
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      setActiveIndex(event.key === 'Home' ? 0 : ordered.length - 1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (active) runCommand(active)
    }
  }

  const optionId = (command: Command) => `${baseId}-${command.id}`
  const listId = `${baseId}-list`

  // A group's heading over its first command, only when not searching (the
  // order is by relevance then).
  const searching = query.trim() !== ''

  return (
    <div
      className="fixed inset-0 z-60 flex items-start justify-center bg-black/50 px-3 pt-[10vh] backdrop-blur-xs motion-safe:animate-[overlay-in_150ms_ease-out] sm:px-4"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={onKeyDown}
        className="border-border bg-surface flex max-h-[75vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border shadow-2xl motion-safe:animate-[dialog-in_200ms_cubic-bezier(0.16,1,0.3,1)]"
      >
        <div className="border-border flex items-center gap-3 border-b px-4">
          <Search aria-hidden className="text-muted h-4 w-4 shrink-0" />
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={active ? optionId(active) : undefined}
            aria-label="Search pages and actions"
            placeholder="Search pages and actions…"
            value={query}
            onChange={event => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            className="text-foreground placeholder:text-muted h-12 min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
          <kbd className="border-border text-muted hidden rounded border px-1.5 py-0.5 font-sans text-[10px] font-medium sm:inline">
            Esc
          </kbd>
        </div>

        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="Pages and actions"
          className="min-h-0 flex-1 overflow-y-auto p-2"
        >
          {ordered.length === 0 && (
            <li role="presentation" className="text-muted px-3 py-8 text-center text-sm">
              Nothing matches “{query.trim()}”.
            </li>
          )}
          {ordered.map((command, index) => {
            const heading =
              !searching && (index === 0 || ordered[index - 1]?.group !== command.group)
                ? command.group
                : null
            const selected = command === active
            const Icon = command.icon
            return (
              <li key={command.id} role="presentation">
                {heading && (
                  <p
                    role="presentation"
                    className="text-muted px-3 pt-3 pb-1 text-[11px] font-semibold tracking-wider uppercase first:pt-1"
                  >
                    {heading}
                  </p>
                )}
                <div
                  id={optionId(command)}
                  role="option"
                  aria-selected={selected}
                  onMouseMove={() => {
                    if (!selected) setActiveIndex(index)
                  }}
                  onClick={() => runCommand(command)}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm',
                    selected ? 'bg-surface-hover text-foreground' : 'text-foreground/90'
                  )}
                >
                  <Icon aria-hidden className="text-muted h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{command.label}</span>
                  {query.trim() && (
                    <span className="text-muted shrink-0 text-[11px]">{command.group}</span>
                  )}
                  {selected && (
                    <CornerDownLeft aria-hidden className="text-muted h-3.5 w-3.5 shrink-0" />
                  )}
                </div>
              </li>
            )
          })}
        </ul>

        <div className="border-border text-muted hidden items-center gap-4 border-t px-4 py-2 text-[11px] sm:flex">
          <span>
            <kbd className="font-sans">↑</kbd> <kbd className="font-sans">↓</kbd> to move
          </span>
          <span>
            <kbd className="font-sans">Enter</kbd> to open
          </span>
          <span>
            <kbd className="font-sans">Esc</kbd> to close
          </span>
        </div>
      </div>
    </div>
  )
}
