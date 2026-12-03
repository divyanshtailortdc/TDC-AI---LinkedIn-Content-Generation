'use client'

import { Button, buttonClassName } from '@/components/button'
import { showToast } from '@/components/toast-notification'
import { FIELD_CLASS, LABEL_CLASS } from '@/components/ui/field'
import { copyText } from '@/lib/blogs/browser-export'
import type { BlogInclude } from '@/lib/blogs/render'
import { sharePath } from '@/lib/blogs/share'
import { Copy, ExternalLink, Link2Off } from 'lucide-react'
import { useId, useState } from 'react'
import { BlogDialog } from './blog-dialog'
import { IncludeFields } from './include-fields'

/** A change to the link: on or off, and what it shows after the article. */
export type ShareChange = { shared?: boolean; include?: BlogInclude }

/**
 * The blog's public link: made here, copied or opened, or turned off, and
 * whether it shows the FAQ and the Sources. The link shows the saved text
 * and follows later saves, to anyone who has it; a change to what it shows
 * applies to the link at once.
 */
export function ShareDialog({
  token,
  include,
  counts,
  dirty,
  onShare,
  onCancel
}: {
  /** The link's secret; null when the blog is not shared. */
  token: string | null
  /** What the link shows (or will show) after the article. */
  include: BlogInclude
  /** How many FAQ answers and References the saved blog has. */
  counts: { faq: number; sources: number }
  /** The editor has changes the link does not show until they are saved. */
  dirty: boolean
  /** Changes the link; resolves false when that failed. */
  onShare: (change: ShareChange) => Promise<boolean>
  onCancel: () => void
}) {
  const [pending, setPending] = useState<'on' | 'off' | 'include' | null>(null)
  // Before the link exists, the choice goes with "Create link"; once it
  // does, each change is saved as it is made (and undone if that failed).
  const [choice, setChoice] = useState<BlogInclude>(include)
  const id = useId()
  // Opened from a click, so always in the browser.
  const url = token ? `${window.location.origin}${sharePath(token)}` : null

  const change = async (shared: boolean) => {
    setPending(shared ? 'on' : 'off')
    await onShare(shared ? { shared, include: choice } : { shared })
    setPending(null)
  }

  const changeInclude = async (next: BlogInclude) => {
    setChoice(next)
    if (!url) return
    setPending('include')
    const ok = await onShare({ include: next })
    if (!ok) setChoice(include)
    setPending(null)
  }

  const fields = (
    <IncludeFields
      legend={url ? 'The link shows' : 'Show after the article'}
      value={choice}
      counts={counts}
      missing="note"
      disabled={pending !== null}
      onChange={next => void changeInclude(next)}
    />
  )

  return (
    <BlogDialog
      title="Share a link"
      description="Anyone with the link can read this blog in their browser, without signing in. Search engines are asked not to list it."
      confirmLabel={url ? undefined : 'Create link'}
      pending={pending === 'on' || pending === 'off'}
      onCancel={onCancel}
      onConfirm={() => void change(true)}
    >
      {url ? (
        <div className="space-y-4">
          <div>
            <label htmlFor={`${id}-url`} className={LABEL_CLASS}>
              Public link
            </label>
            <input
              id={`${id}-url`}
              readOnly
              value={url}
              onFocus={event => event.currentTarget.select()}
              className={FIELD_CLASS}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() =>
                copyText(url).then(
                  () => showToast({ type: 'success', title: 'Link copied' }),
                  () =>
                    showToast({
                      type: 'error',
                      title: 'Could not copy',
                      message: 'Select the link and copy it yourself.'
                    })
                )
              }
            >
              <Copy aria-hidden className="h-4 w-4" />
              Copy link
            </Button>
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClassName({ variant: 'secondary', size: 'sm' })}
            >
              <ExternalLink aria-hidden className="h-4 w-4" />
              Open
            </a>
            <Button
              size="sm"
              variant="secondary"
              loading={pending === 'off'}
              disabled={pending !== null}
              onClick={() => void change(false)}
              className="text-rose-600 sm:ml-auto dark:text-rose-400"
            >
              <Link2Off aria-hidden className="h-4 w-4" />
              Stop sharing
            </Button>
          </div>
          {fields}
          <p className="text-muted text-sm leading-relaxed">
            It shows the last saved version and follows your later saves.
            {dirty && ' Your unsaved changes appear once you save them.'}{' '}
            Changing what it shows applies to the link at once. Stop sharing
            turns this link off for everyone; sharing again makes a new one.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {fields}
          <p className="text-muted text-sm leading-relaxed">
            The link shows the last saved version
            {dirty && ', not your unsaved changes,'} and follows your later
            saves. You can change what it shows or turn it off at any time.
          </p>
        </div>
      )}
    </BlogDialog>
  )
}
