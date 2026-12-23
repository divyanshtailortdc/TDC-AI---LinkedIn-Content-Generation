'use client'

import { buttonClassName } from '@/components/button'
import { PageHeader } from '@/components/page-header'
import { Pagination } from '@/components/pagination'
import { markDataChanged } from '@/components/refresh-on-back'
import { FIELD_CLASS } from '@/components/ui/field'
import { FilterChips } from '@/components/ui/filter-chips'
import { TruncatedText } from '@/components/ui/tooltip'
import { BLOG_KIND_LABELS, isBlogCancelled } from '@/lib/blogs/types'
import { cn } from '@/lib/cn'
import { formatAbsoluteDate, formatRelativeDate } from '@/lib/format-date'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import { PAGE_SIZE, paginate } from '@/lib/pagination'
import {
  AlertCircle,
  ChevronRight,
  Clock,
  FileText,
  Film,
  Globe,
  Newspaper,
  Plus,
  Search,
  Tag,
  Trash2,
  Type
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useState, useTransition } from 'react'
import { deleteBlog } from './actions'
import { BlogDialog } from './[id]/blog-dialog'
import { BlogStatusChip } from './blog-status'
import type { BlogListItem } from './blogs-data'

/** How often the list looks again while a blog is being written. */
const REFRESH_MS = 5000

type Show = 'all' | 'writing' | 'draft' | 'published' | 'failed'

/** Which of the list's filters a blog falls under. */
function shownAs(blog: BlogListItem): Exclude<Show, 'all'> {
  if (blog.generationStatus === 'generating' && !blog.stale) return 'writing'
  if (blog.generationStatus === 'failed' && blog.wordCount === 0) return 'failed'
  if (blog.status === 'published') return 'published'
  return 'draft'
}

const SHOW_LABELS: Record<Show, string> = {
  all: 'All',
  writing: 'Writing',
  draft: 'Drafts',
  published: 'Published',
  failed: 'Failed'
}

export function BlogsClient({ blogs }: { blogs: BlogListItem[] }) {
  const router = useRouter()
  const [show, setShow] = useState<Show>('all')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [deletedIds, setDeletedIds] = useState<Set<string>>(() => new Set())
  const [deleteTarget, setDeleteTarget] = useState<BlogListItem | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleting, startDelete] = useTransition()
  const remainingBlogs = useMemo(
    () => blogs.filter(blog => !deletedIds.has(blog.id)),
    [blogs, deletedIds]
  )
  const writing = remainingBlogs.some(
    blog => blog.generationStatus === 'generating' && !blog.stale
  )
  useEffect(() => {
    if (!writing) return
    const timer = setInterval(() => router.refresh(), REFRESH_MS)
    return () => clearInterval(timer)
  }, [writing, router])

  const counts = useMemo(() => {
    const result: Record<Show, number> = {
      all: remainingBlogs.length,
      writing: 0,
      draft: 0,
      published: 0,
      failed: 0
    }
    for (const blog of remainingBlogs) result[shownAs(blog)] += 1
    return result
  }, [remainingBlogs])

  const needle = query.trim().toLowerCase()
  const visible = remainingBlogs.filter(
    blog =>
      (show === 'all' || shownAs(blog) === show) &&
      (!needle ||
        [blog.title, blog.topic, blog.primaryKeyword].some(text =>
          text.toLowerCase().includes(needle)
        ))
  )
  // Filters with nothing under them are left out, except the one picked.
  const filters = (Object.keys(SHOW_LABELS) as Show[]).filter(
    key => key === 'all' || key === show || counts[key] > 0
  )

  const { rows: pagedBlogs, pageInfo } = useMemo(
    () => paginate(visible, page, PAGE_SIZE),
    [visible, page]
  )

  const confirmDelete = () => {
    if (!deleteTarget) return
    const targetId = deleteTarget.id
    startDelete(async () => {
      setDeleteError(null)
      const result = await deleteBlog(targetId)
      if (!result.success) {
        setDeleteError(result.error)
        setDeleteTarget(null)
        return
      }
      markDataChanged()
      setDeletedIds(prev => {
        const next = new Set(prev)
        next.add(targetId)
        return next
      })
      setDeleteTarget(null)
      router.refresh()
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title="Blogs & Articles"
        description="Long-form, SEO-ready pieces for your own website"
        actions={
          <div className="flex items-center gap-2">
            <Link
              href="/blogs/new?video=1"
              title="Upload a video or paste its link: AI writes the piece from what it shows and says"
              aria-label="Write a blog or article from a video"
              className={buttonClassName({ variant: 'secondary', size: 'sm' })}
            >
              <Film aria-hidden className="text-accent h-4 w-4" />
              <span className="hidden sm:inline">From a video</span>
            </Link>
            <Link href="/blogs/new" className={buttonClassName({ size: 'sm' })}>
              <Plus aria-hidden className="h-4 w-4" />
              New blog or article
            </Link>
          </div>
        }
      />
      <div className="clear-help-button bg-background flex-1 overflow-y-auto p-4 sm:p-6">
        {remainingBlogs.length === 0 ? (
          <EmptyState />
        ) : (
          <div className="space-y-4">
            {deleteError && (
              <p
                role="alert"
                className="rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-400"
              >
                {deleteError}
              </p>
            )}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <FilterChips
                label="Show blogs by status"
                value={show}
                onChange={next => {
                  setShow(next)
                  setPage(1)
                }}
                options={filters.map(key => ({
                  value: key,
                  label: SHOW_LABELS[key],
                  count: counts[key]
                }))}
              />
              <label className="relative block w-full sm:w-72">
                <span className="sr-only">Search blogs</span>
                <Search
                  aria-hidden
                  className="text-muted pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
                />
                <input
                  type="search"
                  value={query}
                  onChange={event => {
                    setQuery(event.target.value)
                    setPage(1)
                  }}
                  placeholder="Search by title, topic or keyword"
                  className={cn(FIELD_CLASS, 'bg-surface h-9 py-1.5 pl-9')}
                />
              </label>
            </div>
            {visible.length === 0 ? (
              <div className="border-border bg-surface text-muted rounded-2xl border border-dashed px-6 py-12 text-center text-sm">
                Nothing matches
                {needle ? (
                  <>
                    {' '}
                    “<span className="text-foreground">{query.trim()}</span>”
                  </>
                ) : null}
                {show !== 'all' ? ` in ${SHOW_LABELS[show].toLowerCase()}` : ''}
                .
              </div>
            ) : (
              <>
                <ul className="space-y-3">
                  {pagedBlogs.map(blog => (
                    <BlogRow
                      key={blog.id}
                      blog={blog}
                      onDeleteClick={() => setDeleteTarget(blog)}
                    />
                  ))}
                </ul>
                <div className="pt-2 pb-4">
                  <Pagination
                    {...pageInfo}
                    noun="blogs"
                    onPageChange={setPage}
                  />
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {deleteTarget && (
        <BlogDialog
          title={`Delete ${deleteTarget.kind === 'article' ? 'article' : 'blog'}?`}
          description={`Are you sure you want to delete "${deleteTarget.title || deleteTarget.topic}"? This will permanently remove it and cannot be undone.`}
          confirmLabel="OK"
          pending={deleting}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={confirmDelete}
        />
      )}
    </div>
  )
}

function BlogRow({
  blog,
  onDeleteClick
}: {
  blog: BlogListItem
  onDeleteClick: () => void
}) {
  const mounted = useHasMounted()
  const writing = blog.generationStatus === 'generating' && !blog.stale
  const heading = blog.title || blog.topic
  const failed =
    blog.generationStatus === 'failed' &&
    blog.generationError &&
    !isBlogCancelled(blog.generationError)
  const KindIcon = blog.kind === 'article' ? Newspaper : FileText

  return (
    <li className="group border-border bg-surface hover:border-brand/40 flex items-start gap-3 rounded-2xl border p-4 shadow-xs transition-[border-color,box-shadow] hover:shadow-md sm:gap-4 sm:p-5">
      <Link
        href={`/blogs/${blog.id}`}
        className="focus-visible:ring-brand/30 flex min-w-0 flex-1 items-start gap-3 rounded-xl focus-visible:ring-3 focus-visible:outline-none sm:gap-4"
      >
        <span
          className={cn(
            'hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl sm:flex',
            writing ? 'bg-brand/10 text-brand' : 'bg-surface-hover text-muted'
          )}
        >
          <KindIcon aria-hidden className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="border-border text-foreground rounded-full border px-2 py-0.5 text-[11px] font-semibold">
              {BLOG_KIND_LABELS[blog.kind]}
            </span>
            <BlogStatusChip
              status={blog.status}
              generationStatus={blog.generationStatus}
              generationStage={blog.generationStage}
              generationError={blog.generationError}
              stale={blog.stale}
              hasText={blog.wordCount > 0}
              publishedTo={blog.publishedTo}
            />
            <span className="text-muted ml-auto inline-flex items-center gap-1 text-xs">
              <Clock aria-hidden className="h-3 w-3" />
              {mounted ? `Updated ${formatRelativeDate(blog.updatedAt)}` : ''}
            </span>
          </div>
          <h2 className="text-foreground group-hover:text-brand-strong mt-2 text-base leading-snug font-semibold transition-colors">
            <TruncatedText
              lines={2}
              text={writing && !blog.title ? `Writing: ${heading}` : heading}
            />
          </h2>
          <div className="text-muted mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            {blog.wordCount > 0 && (
              <span className="inline-flex items-center gap-1">
                <Type aria-hidden className="h-3 w-3" />
                {blog.wordCount.toLocaleString('en-US')} words
              </span>
            )}
            {blog.primaryKeyword && (
              <span className="inline-flex max-w-full min-w-0 items-center gap-1">
                <Tag aria-hidden className="h-3 w-3 shrink-0" />
                <span className="sr-only">Keyword: </span>
                <TruncatedText
                  text={blog.primaryKeyword}
                  className="max-w-[16rem] sm:max-w-xs"
                />
              </span>
            )}
            {blog.status === 'published' && blog.publishedAt && mounted && (
              <span className="inline-flex items-center gap-1">
                <Globe aria-hidden className="h-3 w-3" />
                Published {formatAbsoluteDate(blog.publishedAt)}
              </span>
            )}
          </div>
          {failed && (
            <p className="mt-2 flex items-start gap-1.5 text-xs text-rose-700 dark:text-rose-400">
              <AlertCircle aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {blog.generationError}
              </span>
            </p>
          )}
        </div>
        <ChevronRight
          aria-hidden
          className="text-muted group-hover:text-foreground mt-1 hidden h-4 w-4 shrink-0 transition-[color,translate] group-hover:translate-x-0.5 sm:block"
        />
      </Link>
      <button
        type="button"
        aria-label={`Delete ${heading}`}
        title="Delete"
        onClick={onDeleteClick}
        className="text-muted hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-400 focus-visible:ring-brand/30 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:ring-3 focus-visible:outline-none"
      >
        <Trash2 aria-hidden className="h-4 w-4" />
      </button>
    </li>
  )
}

function EmptyState() {
  return (
    <div className="border-border bg-surface mx-auto mt-8 max-w-md rounded-2xl border-2 border-dashed p-10 text-center">
      <div className="bg-brand/10 mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl">
        <FileText aria-hidden className="text-brand h-7 w-7" />
      </div>
      <h2 className="text-foreground mb-2 text-lg font-semibold">
        No blogs or articles yet
      </h2>
      <p className="text-muted mb-8 text-sm leading-relaxed">
        Give a topic and a keyword, and get a researched, SEO-ready piece in
        your own voice, with its sources cited, ready to edit and paste into
        your website.
      </p>
      <Link href="/blogs/new" className={buttonClassName({ size: 'sm' })}>
        <Plus aria-hidden className="h-4 w-4" />
        New blog or article
      </Link>
    </div>
  )
}
