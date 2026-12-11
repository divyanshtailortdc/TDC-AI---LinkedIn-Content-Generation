'use client'

import { ChevronLeft, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Fragment, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { FOCUS_RING } from '@/components/ui/tone'
import { cn } from '@/lib/cn'
import { pageNumbers, type PageInfo } from '@/lib/pagination'

/**
 * Previous, page numbers and Next for a list of more than one page.
 *
 * A list paged on the server (see loadPage) gets ?page= links, kept alongside
 * `query`: the other params it was loaded with, such as its filter. A list
 * paged in the browser (see paginate) passes `onPageChange` and gets buttons.
 *
 * `variant="footer"` is the Posts list's pager, for a page's main list: under
 * a rule, shown for one page too, with square Previous and Next arrows.
 */
export function Pagination({
  page,
  pageCount,
  total,
  pageSize,
  noun,
  query = {},
  onPageChange,
  scrollTarget,
  variant = 'compact'
}: PageInfo & {
  /** What the list holds, in the plural: "runs", "ideas". */
  noun: string
  query?: Record<string, string>
  onPageChange?: (page: number) => void
  /**
   * Brought into view on a page change, for a list that sits below other
   * content. Otherwise the panel the list scrolls in goes back to its top.
   */
  scrollTarget?: RefObject<HTMLElement | null>
  variant?: 'compact' | 'footer'
}) {
  const pathname = usePathname()
  const footer = variant === 'footer'
  if (footer ? total === 0 : pageCount <= 1) return null

  const first = (page - 1) * pageSize + 1
  const last = Math.min(page * pageSize, total)

  // The list's panel keeps its scroll position across a page change, so the
  // next page would otherwise open scrolled down to these controls.
  const scroll = (event: MouseEvent<HTMLElement>) => {
    if (scrollTarget?.current) {
      scrollTarget.current.scrollIntoView({ block: 'start' })
      return
    }
    for (let el = event.currentTarget.parentElement; el; el = el.parentElement) {
      if (el.scrollTop > 0) {
        el.scrollTo({ top: 0 })
        return
      }
    }
  }

  const goTo = (
    target: number,
    label: string,
    className: string,
    content: ReactNode
  ) => {
    if (onPageChange) {
      return (
        <button
          type="button"
          aria-label={label}
          onClick={event => {
            scroll(event)
            onPageChange(target)
          }}
          className={cn(className, 'cursor-pointer')}
        >
          {content}
        </button>
      )
    }
    const params = new URLSearchParams(query)
    if (target > 1) params.set('page', String(target))
    const search = params.toString()
    return (
      <Link
        href={search ? `${pathname}?${search}` : pathname}
        aria-label={label}
        onClick={event => {
          // A new tab or window leaves this list where it is.
          if (event.metaKey || event.ctrlKey || event.shiftKey) return
          scroll(event)
        }}
        className={className}
      >
        {content}
      </Link>
    )
  }

  // The words Previous and Next show only where there is room for them
  // beside the numbers: not on phones, or in the Posts queue rail.
  const step = (target: number, label: 'Previous' | 'Next') => {
    const icon =
      label === 'Previous' ? (
        <ChevronLeft className="h-3.5 w-3.5" />
      ) : (
        <ChevronRight className="h-3.5 w-3.5" />
      )
    const content = (
      <>
        {label === 'Previous' && icon}
        <span className="hidden @sm:inline">{label}</span>
        {label === 'Next' && icon}
      </>
    )
    if (target < 1 || target > pageCount) {
      return (
        <span aria-disabled className={cn(STEP_CLASS, 'opacity-50')}>
          {content}
        </span>
      )
    }
    return goTo(target, label, cn(STEP_CLASS, 'hover:bg-surface-hover'), content)
  }

  if (footer) {
    const arrow = (target: number, label: 'Previous' | 'Next') => {
      const icon =
        label === 'Previous' ? (
          <ChevronLeft aria-hidden className="h-4 w-4" />
        ) : (
          <ChevronRight aria-hidden className="h-4 w-4" />
        )
      if (target < 1 || target > pageCount) {
        return (
          <span
            aria-disabled
            aria-label={`${label} page`}
            className={cn(FOOTER_ARROW_CLASS, 'text-muted cursor-not-allowed opacity-60')}
          >
            {icon}
          </span>
        )
      }
      return goTo(
        target,
        `${label} page`,
        cn(FOOTER_ARROW_CLASS, 'hover:bg-surface-hover', FOCUS_RING),
        icon
      )
    }
    return (
      <nav
        aria-label="Pagination"
        className="border-border mt-8 flex flex-wrap items-center justify-between gap-3 border-t pt-6"
      >
        <p className="text-muted text-[13px] tabular-nums">
          <span className="text-foreground font-semibold">
            {first}–{last}
          </span>{' '}
          of {total}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {arrow(page - 1, 'Previous')}
          {pageNumbers(page, pageCount).map((n, i) =>
            n === null ? (
              <span
                key={`gap-${i}`}
                aria-hidden
                className="text-muted w-5 text-center text-xs"
              >
                …
              </span>
            ) : n === page ? (
              <span
                key={n}
                aria-current="page"
                className={cn(
                  FOOTER_NUMBER_CLASS,
                  'border-foreground/20 bg-surface-hover text-foreground'
                )}
              >
                {n}
              </span>
            ) : (
              <Fragment key={n}>
                {goTo(
                  n,
                  `Page ${n}`,
                  cn(
                    FOOTER_NUMBER_CLASS,
                    'border-border bg-surface text-muted hover:text-foreground hover:bg-surface-hover',
                    FOCUS_RING
                  ),
                  n
                )}
              </Fragment>
            )
          )}
          {arrow(page + 1, 'Next')}
        </div>
      </nav>
    )
  }

  return (
    <nav
      aria-label="Pagination"
      className="@container flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
    >
      <p className="text-muted text-xs tabular-nums">
        {first === last ? first : `${first}–${last}`} of {total} {noun}
      </p>
      <div className="flex items-center gap-1">
        {step(page - 1, 'Previous')}
        {pageNumbers(page, pageCount).map((n, i) => (
          <Fragment key={n ?? `gap-${i}`}>
            {n === null ? (
              <span aria-hidden className="text-muted w-5 text-center text-xs">
                …
              </span>
            ) : n === page ? (
              <span
                aria-current="page"
                className={cn(NUMBER_CLASS, 'bg-accent text-background')}
              >
                {n}
              </span>
            ) : (
              goTo(
                n,
                `Page ${n}`,
                cn(
                  NUMBER_CLASS,
                  'text-muted hover:bg-surface-hover hover:text-foreground'
                ),
                n
              )
            )}
          </Fragment>
        ))}
        {step(page + 1, 'Next')}
      </div>
    </nav>
  )
}

const STEP_CLASS =
  'border-border text-foreground inline-flex h-7 items-center gap-1 rounded-lg border px-1.5 text-xs font-medium transition-colors @sm:px-2.5'

const NUMBER_CLASS =
  'inline-flex h-7 min-w-7 items-center justify-center rounded-lg px-2 text-xs font-medium tabular-nums transition-colors'

const FOOTER_ARROW_CLASS =
  'border-border bg-surface text-foreground flex h-8 w-8 items-center justify-center rounded-lg border transition-colors'

const FOOTER_NUMBER_CLASS =
  'inline-flex h-8 min-w-8 items-center justify-center rounded-lg border px-2 text-[13px] font-semibold tabular-nums transition-colors'
