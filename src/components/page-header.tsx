import { AppHeaderBar } from '@/components/app-header-bar'
import { FOCUS_RING } from '@/components/ui/tone'
import { cn } from '@/lib/cn'
import { ArrowLeft, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import React from 'react'

/** A page above this one: a step of the breadcrumb trail. */
export interface Crumb {
  label: string
  href: string
}

export interface PageHeaderProps {
  title: React.ReactNode
  badge?: string
  description?: React.ReactNode
  /**
   * The pages above this one, top first (Ideas, then Runs, on a run's page).
   * The header draws a Back button to the last of them and, when the bar has
   * room, the trail before the title. Pages a person can reach from more than
   * one place pass the one they came from.
   */
  breadcrumbs?: Crumb[]
  actions?: React.ReactNode
  /**
   * Tabs or filters. They get their own toolbar strip under the bar, so the
   * bar itself is the same height on every page.
   */
  bottomContent?: React.ReactNode
  /**
   * Many actions: they move to a row of their own whenever they do not fit
   * beside the title, which keeps room to stay readable (AppHeaderBar's `wrap`).
   */
  wrapActions?: boolean
}

/**
 * Back to the page above, then the trail to it. On the same row as the title,
 * so the bar keeps its one height; on a narrow bar only the Back button shows.
 */
export function Breadcrumbs({ crumbs }: { crumbs: Crumb[] }) {
  const parent = crumbs[crumbs.length - 1]
  if (!parent) return null
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2">
      <Link
        href={parent.href}
        aria-label={`Back to ${parent.label}`}
        title={`Back to ${parent.label}`}
        className={cn(
          'border-border text-muted hover:bg-surface-hover hover:text-foreground flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors',
          FOCUS_RING
        )}
      >
        <ArrowLeft aria-hidden className="h-4 w-4" />
      </Link>
      <ol className="hidden min-w-0 items-center gap-1 text-sm font-medium @3xl:flex">
        {crumbs.map(crumb => (
          <li key={crumb.href} className="flex min-w-0 items-center gap-1">
            <Link
              href={crumb.href}
              className={cn(
                'text-muted hover:text-foreground max-w-[14rem] truncate rounded hover:underline',
                FOCUS_RING
              )}
            >
              {crumb.label}
            </Link>
            <ChevronRight aria-hidden className="text-muted/70 h-4 w-4 shrink-0" />
          </li>
        ))}
      </ol>
    </nav>
  )
}

/** A route's title bar: the shared header, with the page's own actions. */
export function PageHeader({
  title,
  badge,
  description,
  breadcrumbs,
  actions,
  bottomContent,
  wrapActions = false
}: PageHeaderProps) {
  const lead = breadcrumbs?.length ? <Breadcrumbs crumbs={breadcrumbs} /> : null
  return (
    <div className="z-10 w-full flex-none">
      <AppHeaderBar actions={actions} wrap={wrapActions}>
        {/* A basis, not flex-1's zero: on a narrow bar the actions wrap to
            their own row before the title is squeezed (the Ideas title
            showed as "I." on a phone). */}
        <div
          className={
            wrapActions ? 'min-w-0 flex-[1_1_14rem]' : 'min-w-0 flex-[1_1_10rem]'
          }
        >
          <div className="flex min-w-0 items-center gap-2">
            {lead && <div className="min-w-0 shrink-0">{lead}</div>}
            {typeof title === 'string' ? (
              <h1 className="text-foreground truncate text-xl font-bold tracking-tight sm:text-2xl">
                {title}
              </h1>
            ) : (
              title
            )}
            {badge && (
              <span className="bg-accent/10 text-accent ml-1 shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold">
                {badge}
              </span>
            )}
          </div>
          {description && (
            <p className="text-muted mt-1 truncate text-xs sm:text-sm">
              {description}
            </p>
          )}
        </div>
      </AppHeaderBar>

      {bottomContent && (
        <div className="border-border bg-surface border-b px-4 py-3 sm:px-6">
          {/* One row that scrolls sideways rather than wrapping taller. */}
          <div className="w-full overflow-x-auto">{bottomContent}</div>
        </div>
      )}
    </div>
  )
}
