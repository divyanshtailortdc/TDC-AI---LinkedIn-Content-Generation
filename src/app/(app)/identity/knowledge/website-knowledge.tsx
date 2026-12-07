'use client'

import { ConfirmPopover } from '@/components/confirm-popover'
import { showToast } from '@/components/toast-notification'
import { EmptyState } from '@/components/ui/empty-state'
import { FIELD_CLASS, Select, TextArea, TextField } from '@/components/ui/field'
import {
  FilterChips,
  type FilterChipOption
} from '@/components/ui/filter-chips'
import { StatusChip } from '@/components/ui/status-chip'
import { TimeAgo } from '@/components/ui/time-ago'
import type { Tone } from '@/components/ui/tone'
import { cn } from '@/lib/cn'
import { formatAbsoluteDate } from '@/lib/format-date'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import type { PageSummary, SourceSummary } from '@/lib/knowledge/sources'
import {
  KNOWLEDGE_LIMITS,
  PAGE_TYPE_LABELS,
  type KnowledgeDocumentStatus
} from '@/lib/knowledge/types'
import {
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Trash2
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  addWebsite,
  changePage,
  changeWebsiteSettings,
  listWebsitePages,
  listWebsites,
  refreshWebsite,
  removeWebsite,
  testKnowledgeSearch,
  type TestSearchHit
} from './website-actions'

/** How often the view asks for news while a website is being read. */
const POLL_MS = 3000

const REFRESH_CHOICES = [
  { days: 1, label: 'Every day' },
  { days: 3, label: 'Every 3 days' },
  { days: 7, label: 'Every week' },
  { days: 14, label: 'Every 2 weeks' },
  { days: 30, label: 'Every month' },
  { days: 0, label: 'Only when I refresh it' }
]

const PAGE_STATUS: Record<
  KnowledgeDocumentStatus,
  { label: string; tone: Tone }
> = {
  active: { label: 'Read', tone: 'success' },
  pending: { label: 'Waiting', tone: 'brand' },
  failed: { label: "Couldn't read", tone: 'danger' },
  gone: { label: 'Removed from the site', tone: 'neutral' },
  excluded: { label: 'Left out', tone: 'neutral' }
}

const isReading = (s: SourceSummary) =>
  s.refreshRequested || s.latestCrawl?.status === 'fetching'

const hostOf = (s: SourceSummary) => s.host ?? s.url ?? s.label

const fail = (title: string, message: string) =>
  showToast({ type: 'error', title, message })

/**
 * The Knowledge base's "Websites" view: sites read page by page and kept up
 * to date. Ideas, posts and blogs search the passages read from them. While
 * a site is being read the view asks for news every few seconds.
 */
export function WebsiteKnowledge({
  initialSources,
  ownWebsiteUrl,
  crawlingOn
}: {
  initialSources: SourceSummary[]
  /** The identity's website, offered when no website is marked as its own. */
  ownWebsiteUrl: string | null
  /** KNOWLEDGE_CRAWL is on: off, nothing new is read. */
  crawlingOn: boolean
}) {
  const [sources, setSources] = useState(initialSources)
  const [shownInitial, setShownInitial] = useState(initialSources)
  if (initialSources !== shownInitial) {
    setShownInitial(initialSources)
    setSources(initialSources)
  }

  const reading = sources.some(isReading)
  useEffect(() => {
    if (!reading) return
    const timer = setInterval(async () => {
      const res = await listWebsites().catch(() => null)
      if (res?.success) setSources(res.sources)
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [reading])

  const reload = async () => {
    const res = await listWebsites()
    if (res.success) setSources(res.sources)
  }

  const hasOwn = sources.some(s => s.isOwn)

  return (
    <div className="space-y-6">
      <p className="text-muted text-sm leading-relaxed">
        Websites read page by page and read again on a schedule. Ideas, posts
        and blogs search what they say, and quote it with a link to the page.
      </p>

      {!crawlingOn && (
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-300">
          Reading websites is switched off on this server. What was read before
          is still searched; nothing new is read.
        </div>
      )}

      {ownWebsiteUrl && !hasOwn && (
        <OwnWebsiteOffer url={ownWebsiteUrl} onAdded={reload} />
      )}

      <AddWebsiteForm onAdded={reload} />

      {sources.length === 0 ? (
        <EmptyState
          icon={Globe}
          title="No websites yet"
          description="Add your website, or a site you write about. Its pages are read in the background, most important first."
        />
      ) : (
        <ul className="space-y-4">
          {sources.map(source => (
            <li key={source.id}>
              <SourceCard source={source} onChanged={reload} />
            </li>
          ))}
        </ul>
      )}

      <TestSearch />
    </div>
  )
}

function OwnWebsiteOffer({
  url,
  onAdded
}: {
  url: string
  onAdded: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  let host = url
  try {
    host = new URL(url).hostname.replace(/^www\./, '')
  } catch {
    // Shown as typed.
  }
  const add = async () => {
    setBusy(true)
    try {
      const res = await addWebsite({ url, isOwn: true })
      if (!res.success) return fail("Couldn't add the website", res.error)
      showToast({
        type: 'success',
        title: 'Website added',
        message: `${host} is being read.`
      })
      await onAdded()
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="border-accent/30 bg-accent/5 flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
      <div className="flex min-w-0 items-start gap-2">
        <Sparkles aria-hidden className="text-accent mt-0.5 h-4 w-4 shrink-0" />
        <p className="text-foreground text-sm">
          Read <span className="font-semibold">{host}</span>, your website, so
          posts can quote your own pages.
        </p>
      </div>
      <button
        type="button"
        onClick={add}
        disabled={busy}
        className="bg-accent hover:bg-accent-hover text-background flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium shadow-sm transition-colors disabled:opacity-50"
      >
        {busy && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}
        Add my website
      </button>
    </section>
  )
}

function AddWebsiteForm({ onAdded }: { onAdded: () => Promise<void> }) {
  const [url, setUrl] = useState('')
  const [isOwn, setIsOwn] = useState(false)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!url.trim()) return
    setBusy(true)
    try {
      const res = await addWebsite({ url, isOwn })
      if (!res.success) return fail("Couldn't add the website", res.error)
      showToast({
        type: 'success',
        title: 'Website added',
        message: `${res.source ? hostOf(res.source) : 'The site'} is being read. Its pages appear here as they are read.`
      })
      setUrl('')
      setIsOwn(false)
      await onAdded()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        void submit()
      }}
      className="border-border bg-surface space-y-3 rounded-xl border p-5"
    >
      <label
        htmlFor="website-url"
        className="text-foreground block text-sm font-semibold"
      >
        Add a website
      </label>
      <div className="flex gap-2">
        <TextField
          id="website-url"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={url}
          onChange={e => setUrl(e.target.value)}
          placeholder="https://example.com"
          className="flex-1 px-3.5"
        />
        <button
          type="submit"
          disabled={busy || !url.trim()}
          className="bg-accent hover:bg-accent-hover text-background flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium shadow-sm transition-colors disabled:opacity-50"
        >
          {busy ? (
            <>
              <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
              Adding…
            </>
          ) : (
            'Add'
          )}
        </button>
      </div>
      <label className="text-muted flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={isOwn}
          onChange={e => setIsOwn(e.target.checked)}
          className="accent-accent h-3.5 w-3.5"
        />
        This is our own website (more pages are read, and its product and
        pricing pages rank first)
      </label>
      <p className="text-muted text-xs">
        An address with a path, like example.com/blog, reads only that part of
        the site.
      </p>
    </form>
  )
}

function sourceStatus(s: SourceSummary): {
  label: string
  tone: Tone
  spinning?: boolean
} {
  if (s.status === 'paused') return { label: 'Paused', tone: 'neutral' }
  if (s.latestCrawl?.status === 'fetching')
    return { label: 'Reading pages', tone: 'brand', spinning: true }
  if (s.refreshRequested)
    return { label: 'Starting', tone: 'brand', spinning: true }
  if (s.status === 'error') return { label: "Can't be read", tone: 'danger' }
  if (!s.lastSuccessAt) return { label: 'Not read yet', tone: 'neutral' }
  return { label: 'Up to date', tone: 'success' }
}

function crawlLine(s: SourceSummary): string | null {
  const crawl = s.latestCrawl
  if (!crawl) return null
  const st = crawl.stats
  if (crawl.status === 'fetching') {
    const done = st.fetched + st.notModified
    return st.discovered > 0
      ? `${done} of ${st.discovered} pages checked so far`
      : 'Finding the pages'
  }
  const parts = [
    st.added && `${st.added} new`,
    st.changed && `${st.changed} changed`,
    st.unchanged + st.notModified &&
      `${st.unchanged + st.notModified} unchanged`,
    st.removed && `${st.removed} removed`,
    st.failed && `${st.failed} couldn't be read`
  ].filter(Boolean)
  if (crawl.status === 'failed')
    return crawl.error ? `Last read failed: ${crawl.error}` : 'Last read failed'
  return parts.length ? `Last read: ${parts.join(', ')}` : null
}

function SourceCard({
  source,
  onChanged
}: {
  source: SourceSummary
  onChanged: () => Promise<void>
}) {
  const mounted = useHasMounted()
  const [panel, setPanel] = useState<'pages' | 'settings' | null>(null)
  const [pageFilter, setPageFilter] = useState<KnowledgeDocumentStatus | 'all'>(
    'all'
  )
  const [busy, setBusy] = useState<'refresh' | 'remove' | null>(null)
  const status = sourceStatus(source)
  const line = crawlLine(source)
  const total = Object.values(source.pages).reduce((a, b) => a + b, 0)

  const refresh = async () => {
    setBusy('refresh')
    try {
      const res = await refreshWebsite(source.id)
      if (!res.success) return fail("Couldn't refresh", res.error)
      await onChanged()
    } finally {
      setBusy(null)
    }
  }

  const remove = async () => {
    setBusy('remove')
    try {
      const res = await removeWebsite(source.id)
      if (!res.success) return fail("Couldn't remove the website", res.error)
      showToast({
        type: 'info',
        title: 'Website removed',
        message: `${hostOf(source)} and its pages were removed from the knowledge base.`
      })
      await onChanged()
    } finally {
      setBusy(null)
    }
  }

  const togglePanel = (next: 'pages' | 'settings') =>
    setPanel(panel === next ? null : next)

  return (
    <article className="border-border bg-surface space-y-3 rounded-xl border p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        {/* At least 16rem, so on a phone the buttons wrap below the name. */}
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-2">
            <Globe aria-hidden className="text-accent h-4 w-4 shrink-0" />
            <h3 className="text-foreground truncate text-sm font-semibold">
              {source.label}
            </h3>
            {source.isOwn && (
              <span className="bg-accent/10 text-accent rounded-full px-2 py-0.5 text-[11px] font-semibold">
                Your website
              </span>
            )}
            <StatusChip tone={status.tone} spinning={status.spinning}>
              {status.label}
            </StatusChip>
          </div>
          {source.url && (
            <a
              href={source.url}
              target="_blank"
              rel="noreferrer"
              className="text-muted hover:text-accent mt-1 inline-flex items-center gap-1 text-xs"
            >
              {source.url.replace(/^https?:\/\//, '')}
              <ExternalLink aria-hidden className="h-3 w-3" />
            </a>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={refresh}
            disabled={
              busy !== null || isReading(source) || source.status === 'paused'
            }
            title="Read the site again now"
            className="text-muted hover:text-foreground hover:bg-surface-hover inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors disabled:opacity-50"
          >
            <RefreshCw
              aria-hidden
              className={cn(
                'h-3.5 w-3.5',
                busy === 'refresh' && 'animate-spin'
              )}
            />
            Refresh now
          </button>
          <button
            type="button"
            onClick={() => togglePanel('settings')}
            aria-expanded={panel === 'settings'}
            title="Settings"
            className="text-muted hover:text-foreground hover:bg-surface-hover inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors"
          >
            <Settings2 aria-hidden className="h-4 w-4" />
            <span className="sr-only">Settings</span>
          </button>
          <ConfirmPopover
            title="Remove this website?"
            description="Its pages and everything read from them leave the knowledge base. Posts already written keep their text."
            confirmLabel="Remove"
            onConfirm={remove}
            disabled={busy !== null}
          >
            <button
              type="button"
              disabled={busy !== null}
              title="Remove website"
              className="text-muted inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:text-rose-500"
            >
              {busy === 'remove' ? (
                <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 aria-hidden className="h-4 w-4" />
              )}
              <span className="sr-only">Remove website</span>
            </button>
          </ConfirmPopover>
        </div>
      </div>

      <p className="text-muted text-xs leading-relaxed">
        <span className="text-foreground font-medium tabular-nums">
          {source.pages.active}
        </span>{' '}
        {source.pages.active === 1 ? 'page' : 'pages'} read ·{' '}
        <span className="tabular-nums">{source.chunkCount}</span> passages
        {source.lastSuccessAt && (
          <>
            {' · '}
            <TimeAgo value={source.lastSuccessAt} prefix="last read" />
          </>
        )}
        {mounted && source.nextRefreshAt && !isReading(source) && (
          <> · next read {formatAbsoluteDate(new Date(source.nextRefreshAt))}</>
        )}
        {source.settings.refreshDays === 0 &&
          ' · read again only when you refresh it'}
      </p>

      {line && <p className="text-muted text-xs">{line}</p>}
      {source.status === 'error' && source.lastError && (
        <p className="text-xs text-rose-600 dark:text-rose-400">
          {source.lastError}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            setPageFilter('all')
            togglePanel('pages')
          }}
          aria-expanded={panel === 'pages'}
          className="text-accent text-xs font-medium hover:underline"
        >
          {panel === 'pages' ? 'Hide pages' : `Show pages (${total})`}
        </button>
        {source.pages.failed > 0 && (
          <button
            type="button"
            onClick={() => {
              setPageFilter('failed')
              setPanel('pages')
            }}
            className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
          >
            {source.pages.failed}{' '}
            {source.pages.failed === 1 ? "page couldn't" : "pages couldn't"} be
            read
          </button>
        )}
      </div>

      {panel === 'settings' && (
        <SourceSettings
          source={source}
          onSaved={async () => {
            setPanel(null)
            await onChanged()
          }}
        />
      )}
      {panel === 'pages' && (
        <SourcePages
          source={source}
          filter={pageFilter}
          onFilter={setPageFilter}
          onChanged={onChanged}
        />
      )}
    </article>
  )
}

const linesOf = (text: string) =>
  text
    .split(/\n|,/)
    .map(p => p.trim())
    .filter(Boolean)

function SourceSettings({
  source,
  onSaved
}: {
  source: SourceSummary
  onSaved: () => Promise<void>
}) {
  const s = source.settings
  const [label, setLabel] = useState(source.label)
  const [maxPages, setMaxPages] = useState(String(s.maxPages))
  const [refreshDays, setRefreshDays] = useState(s.refreshDays)
  const [blogPostsKept, setBlogPostsKept] = useState(String(s.blogPostsKept))
  const [include, setInclude] = useState(s.includePaths.join('\n'))
  const [exclude, setExclude] = useState(s.excludePaths.join('\n'))
  const [paused, setPaused] = useState(source.status === 'paused')
  const [busy, setBusy] = useState(false)
  const refreshChoices = REFRESH_CHOICES.some(c => c.days === refreshDays)
    ? REFRESH_CHOICES
    : [
        ...REFRESH_CHOICES,
        { days: refreshDays, label: `Every ${refreshDays} days` }
      ]

  const save = async () => {
    setBusy(true)
    try {
      const res = await changeWebsiteSettings(source.id, {
        label,
        maxPages: Number(maxPages) || s.maxPages,
        refreshDays,
        blogPostsKept: Number.isFinite(Number(blogPostsKept))
          ? Number(blogPostsKept)
          : s.blogPostsKept,
        includePaths: linesOf(include),
        excludePaths: linesOf(exclude),
        paused
      })
      if (!res.success) return fail("Couldn't save the settings", res.error)
      showToast({
        type: 'success',
        title: 'Settings saved',
        message: 'They apply from the next read.'
      })
      await onSaved()
    } finally {
      setBusy(false)
    }
  }

  const field = 'text-foreground mb-1 block text-xs font-medium'
  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        void save()
      }}
      className="border-border bg-surface-hover/50 grid gap-4 rounded-xl border p-4 sm:grid-cols-2"
    >
      <div className="sm:col-span-2">
        <label htmlFor={`label-${source.id}`} className={field}>
          Name
        </label>
        <TextField
          id={`label-${source.id}`}
          value={label}
          maxLength={120}
          onChange={e => setLabel(e.target.value)}
          className="bg-surface py-1.5"
        />
      </div>
      <div>
        <label htmlFor={`max-${source.id}`} className={field}>
          Pages to keep
        </label>
        <input
          id={`max-${source.id}`}
          type="number"
          inputMode="numeric"
          min={1}
          max={KNOWLEDGE_LIMITS.maxPagesCap}
          value={maxPages}
          onChange={e => setMaxPages(e.target.value)}
          className={cn(FIELD_CLASS, 'bg-surface py-1.5')}
        />
        <p className="text-muted mt-1 text-[11px]">
          The most important first: home, products, pricing, then the rest.
        </p>
      </div>
      <div>
        <label htmlFor={`refresh-${source.id}`} className={field}>
          Read again
        </label>
        <Select
          id={`refresh-${source.id}`}
          value={String(refreshDays)}
          onChange={e => setRefreshDays(Number(e.target.value))}
          className={cn(FIELD_CLASS, 'bg-surface py-1.5')}
        >
          {refreshChoices.map(c => (
            <option key={c.days} value={c.days}>
              {c.label}
            </option>
          ))}
        </Select>
        <p className="text-muted mt-1 text-[11px]">
          Pages that rarely change are read less often.
        </p>
      </div>
      <div>
        <label htmlFor={`include-${source.id}`} className={field}>
          Only these sections
        </label>
        <TextArea
          id={`include-${source.id}`}
          rows={3}
          value={include}
          onChange={e => setInclude(e.target.value)}
          placeholder={'/products\n/pricing'}
          className="bg-surface p-2 font-mono text-xs"
        />
        <p className="text-muted mt-1 text-[11px]">
          One path per line. Empty reads the whole site.
        </p>
      </div>
      <div>
        <label htmlFor={`exclude-${source.id}`} className={field}>
          Never these sections
        </label>
        <TextArea
          id={`exclude-${source.id}`}
          rows={3}
          value={exclude}
          onChange={e => setExclude(e.target.value)}
          placeholder={'/careers\n/legal'}
          className="bg-surface p-2 font-mono text-xs"
        />
      </div>
      <div>
        <label htmlFor={`blog-${source.id}`} className={field}>
          Blog posts to keep
        </label>
        <input
          id={`blog-${source.id}`}
          type="number"
          inputMode="numeric"
          min={0}
          max={200}
          value={blogPostsKept}
          onChange={e => setBlogPostsKept(e.target.value)}
          className={cn(FIELD_CLASS, 'bg-surface py-1.5')}
        />
        <p className="text-muted mt-1 text-[11px]">The newest ones.</p>
      </div>
      <label className="text-foreground flex items-start gap-2 self-center text-xs">
        <input
          type="checkbox"
          checked={paused}
          onChange={e => setPaused(e.target.checked)}
          className="accent-accent mt-0.5 h-3.5 w-3.5"
        />
        <span>
          Pause: keep what was read and search it, but read nothing new
        </span>
      </label>
      <div className="flex justify-end sm:col-span-2">
        <button
          type="submit"
          disabled={busy}
          className="bg-accent hover:bg-accent-hover text-background flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium shadow-sm transition-colors disabled:opacity-50"
        >
          {busy && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}
          Save
        </button>
      </div>
    </form>
  )
}

function SourcePages({
  source,
  filter,
  onFilter,
  onChanged
}: {
  source: SourceSummary
  filter: KnowledgeDocumentStatus | 'all'
  onFilter: (next: KnowledgeDocumentStatus | 'all') => void
  onChanged: () => Promise<void>
}) {
  const [pages, setPages] = useState<PageSummary[] | null>(null)
  const [total, setTotal] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const status = filter === 'all' ? undefined : filter
  // The page counts change while a crawl reads; the list follows them.
  const version = JSON.stringify(source.pages)
  const shown = useRef(0)

  useEffect(() => {
    let live = true
    listWebsitePages(source.id, {
      status,
      offset: 0
    }).then(res => {
      if (!live) return
      if (!res.success) return fail("Couldn't load the pages", res.error)
      setPages(res.pages)
      setTotal(res.total)
      shown.current = res.pages.length
    })
    return () => {
      live = false
    }
  }, [source.id, status, version])

  const more = async () => {
    setLoadingMore(true)
    try {
      const res = await listWebsitePages(source.id, {
        status,
        offset: shown.current
      })
      if (!res.success) return fail("Couldn't load the pages", res.error)
      setPages(prev => [...(prev ?? []), ...res.pages])
      setTotal(res.total)
      shown.current += res.pages.length
    } finally {
      setLoadingMore(false)
    }
  }

  const act = async (
    page: PageSummary,
    action: 'exclude' | 'restore' | 'refresh'
  ) => {
    setBusyId(page.id)
    try {
      const res = await changePage(page.id, action)
      if (!res.success) return fail("Couldn't change the page", res.error)
      if (action === 'refresh') {
        showToast({
          type: 'info',
          title: 'Page queued',
          message: 'It is read again within a minute or two.'
        })
      }
      await onChanged()
    } finally {
      setBusyId(null)
    }
  }

  const options: FilterChipOption<KnowledgeDocumentStatus | 'all'>[] = [
    {
      value: 'all',
      label: 'All',
      count: Object.values(source.pages).reduce((a, b) => a + b, 0)
    },
    ...(Object.keys(PAGE_STATUS) as KnowledgeDocumentStatus[])
      .filter(k => source.pages[k] > 0 || k === filter)
      .map(k => ({
        value: k,
        label: PAGE_STATUS[k].label,
        count: source.pages[k],
        tone: PAGE_STATUS[k].tone
      }))
  ]

  return (
    <div className="border-border space-y-3 border-t pt-3">
      <FilterChips
        options={options}
        value={filter}
        onChange={onFilter}
        label="Show pages by status"
      />
      {pages === null ? (
        <p className="text-muted flex items-center gap-1.5 text-xs">
          <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
          Loading pages…
        </p>
      ) : pages.length === 0 ? (
        <p className="text-muted text-xs">
          {filter === 'all'
            ? 'No pages yet. They appear here as the site is read.'
            : 'No pages here.'}
        </p>
      ) : (
        <ul className="divide-border divide-y">
          {pages.map(page => (
            <PageRow
              key={page.id}
              page={page}
              busy={busyId === page.id}
              onAction={action => act(page, action)}
            />
          ))}
        </ul>
      )}
      {pages && pages.length < total && (
        <button
          type="button"
          onClick={more}
          disabled={loadingMore}
          className="text-accent inline-flex items-center gap-1.5 text-xs font-medium hover:underline disabled:opacity-50"
        >
          {loadingMore && (
            <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
          )}
          Show more ({total - pages.length} left)
        </button>
      )}
    </div>
  )
}

function PageRow({
  page,
  busy,
  onAction
}: {
  page: PageSummary
  busy: boolean
  onAction: (action: 'exclude' | 'restore' | 'refresh') => void
}) {
  const st = PAGE_STATUS[page.status]
  const path = (() => {
    if (!page.url) return null
    try {
      const u = new URL(page.url)
      return `${u.pathname}${u.search}` || '/'
    } catch {
      return page.url
    }
  })()
  const action = (
    label: string,
    kind: 'exclude' | 'restore' | 'refresh',
    title: string
  ) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => onAction(kind)}
      title={title}
      className="text-muted hover:text-foreground text-[11px] font-medium hover:underline disabled:opacity-50"
    >
      {label}
    </button>
  )
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-foreground truncate text-xs font-medium">
            {page.title || path}
          </span>
          {page.pageType && page.pageType !== 'other' && (
            <span className="bg-surface-hover text-muted rounded px-1.5 py-px text-[10px] font-medium">
              {PAGE_TYPE_LABELS[page.pageType]}
            </span>
          )}
          {page.status !== 'active' && (
            <StatusChip tone={st.tone} size="xs">
              {st.label}
            </StatusChip>
          )}
        </div>
        {page.url && (
          <a
            href={page.url}
            target="_blank"
            rel="noreferrer"
            className="text-muted hover:text-accent block truncate text-[11px]"
          >
            {path}
          </a>
        )}
        <p className="text-muted text-[11px]">
          {page.status === 'active' && (
            <>
              {page.claimsCount} {page.claimsCount === 1 ? 'fact' : 'facts'}
              {page.changedAt && (
                <>
                  {' · '}
                  <TimeAgo value={page.changedAt} prefix="changed" />
                </>
              )}
            </>
          )}
          {page.status === 'gone' && page.redirectedTo && (
            <>Now at {page.redirectedTo}</>
          )}
          {page.status === 'gone' && page.goneAt && !page.redirectedTo && (
            <TimeAgo value={page.goneAt} prefix="removed" />
          )}
          {(page.status === 'failed' || page.status === 'excluded') &&
            page.lastError}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {busy && (
          <Loader2
            aria-hidden
            className="text-muted h-3.5 w-3.5 animate-spin"
          />
        )}
        {page.status !== 'excluded' &&
          page.status !== 'pending' &&
          action('Read again', 'refresh', 'Read this page again now')}
        {page.status !== 'excluded' &&
          page.status !== 'gone' &&
          action(
            'Leave out',
            'exclude',
            'Stop reading and searching this page'
          )}
        {page.status === 'excluded' &&
          action('Put back', 'restore', 'Read and search this page again')}
      </div>
    </li>
  )
}

/**
 * What the AI finds for a question, searched the same way ideas and blogs
 * search: every website and document of the identity.
 */
function TestSearch() {
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{
    query: string
    hits: TestSearchHit[]
    vector: boolean
  } | null>(null)

  const run = async () => {
    const q = query.trim()
    if (!q) return
    setBusy(true)
    try {
      const res = await testKnowledgeSearch(q)
      if (!res.success) return fail("Couldn't search", res.error)
      setResult({ query: q, hits: res.hits, vector: res.vector })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="border-border bg-surface space-y-3 rounded-xl border p-5">
      <div>
        <h2 className="text-foreground text-sm font-semibold">Try a search</h2>
        <p className="text-muted mt-0.5 text-xs">
          See what the AI finds in your knowledge base for a question.
        </p>
      </div>
      <form
        role="search"
        onSubmit={e => {
          e.preventDefault()
          void run()
        }}
        className="flex gap-2"
      >
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden
            className="text-muted pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2"
          />
          <TextField
            aria-label="Search the knowledge base"
            value={query}
            maxLength={300}
            onChange={e => setQuery(e.target.value)}
            placeholder="e.g. How much does the Pro plan cost?"
            className="pl-8"
          />
        </div>
        <button
          type="submit"
          disabled={busy || !query.trim()}
          className="border-border hover:bg-surface-hover text-foreground flex shrink-0 items-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-medium transition-colors disabled:opacity-50"
        >
          {busy && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}
          Search
        </button>
      </form>
      {result && (
        <div className="space-y-2">
          {result.hits.length === 0 ? (
            <p className="text-muted text-xs">
              Nothing relevant to “{result.query}”. The AI would write without
              your knowledge base here.
            </p>
          ) : (
            <ol className="space-y-2">
              {result.hits.map((hit, i) => (
                <li
                  key={`${hit.url}-${i}`}
                  className="bg-surface-hover border-border space-y-1 rounded-lg border p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-foreground min-w-0 truncate text-xs font-semibold">
                      {hit.title}
                      {hit.headingPath && (
                        <span className="text-muted font-normal">
                          {' › '}
                          {hit.headingPath}
                        </span>
                      )}
                    </p>
                    {hit.similarity !== null && (
                      <span
                        className="text-muted text-[10px] tabular-nums"
                        title="How close the passage is to the question (0 to 1)"
                      >
                        match {hit.similarity.toFixed(2)}
                      </span>
                    )}
                  </div>
                  <p className="text-muted line-clamp-3 text-xs leading-relaxed">
                    {hit.content}
                  </p>
                  {hit.url && (
                    <a
                      href={hit.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-accent inline-flex items-center gap-1 text-[11px] hover:underline"
                    >
                      {hit.url.replace(/^https?:\/\//, '')}
                      <ExternalLink aria-hidden className="h-3 w-3" />
                    </a>
                  )}
                </li>
              ))}
            </ol>
          )}
          {!result.vector && (
            <p className="text-muted text-[11px]">
              Matched by words only: the question couldn&apos;t be embedded just
              now.
            </p>
          )}
        </div>
      )}
    </section>
  )
}
