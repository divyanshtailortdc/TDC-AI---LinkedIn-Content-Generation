'use client'

import { PageHeader } from '@/components/page-header'
import { blogViewKey, isBlogCancelled } from '@/lib/blogs/types'
import type { BlogSearchView } from '@/lib/search-console/types'
import { useRouter } from 'next/navigation'
import { useCallback } from 'react'
import type { BlogEditorBlog, BlogLabels } from '../blogs-data'
import { BlogEditor } from './blog-editor'
import { BlogProgress } from './blog-progress'

/**
 * A blog's page: its progress while it is first written (or why that
 * failed), then the editor.
 */
export function BlogView({
  initial,
  labels,
  search
}: {
  initial: BlogEditorBlog
  labels: BlogLabels
  /** How it does in Google search, once published. */
  search: BlogSearchView | null
}) {
  const router = useRouter()
  const refresh = useCallback(() => router.refresh(), [router])
  const firstWriting =
    initial.wordCount === 0 &&
    (initial.generationStatus === 'generating' ||
      initial.generationStatus === 'failed')

  if (firstWriting) {
    const description =
      initial.generationStatus === 'failed'
        ? isBlogCancelled(initial.generationError)
          ? 'Generation stopped'
          : 'Could not be written'
        : initial.stale
          ? 'Generation stopped'
          : 'Being written'
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PageHeader
          breadcrumbs={[{ label: 'Blogs & Articles', href: '/blogs' }]}
          title={initial.brief.topic}
          description={description}
        />
        <div className="clear-help-button bg-background relative flex-1 overflow-y-auto p-4 sm:p-6">
          <BlogProgress
            blogId={initial.id}
            brief={initial.brief}
            initial={{
              status: initial.generationStatus,
              stage: initial.generationStage,
              error: initial.generationError,
              stale: initial.stale
            }}
            startedAt={initial.generationStartedAt}
            onReady={refresh}
            onCancelled={refresh}
            onRetried={refresh}
          />
        </div>
      </div>
    )
  }

  // Keyed by the version it shows and the run it is in: a finished, failed
  // or stopped run (refreshed from the server) opens the editor afresh.
  return (
    <BlogEditor
      key={blogViewKey(initial)}
      initial={initial}
      labels={labels}
      search={search}
    />
  )
}
