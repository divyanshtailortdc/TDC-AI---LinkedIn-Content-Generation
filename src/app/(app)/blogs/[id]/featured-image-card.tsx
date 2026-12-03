'use client'

import { Button } from '@/components/button'
import { TextField } from '@/components/ui/field'
import { choosePictureFile } from '@/lib/blogs/picture-file'
import { BLOG_LIMITS, type FeaturedImage } from '@/lib/blogs/types'
import { cn } from '@/lib/cn'
import { Download, ImageIcon, ImageUp, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { useId, useState, type DragEvent } from 'react'

/**
 * The piece's featured image above its title: the picture, its alt text and
 * caption (saved with the text), and Make again (with what to change),
 * Upload (the author's own picture, also by dropping it on the card),
 * Remove and Download. A failed attempt says why and offers Make again.
 */
export function FeaturedImageCard({
  image,
  url,
  alt,
  caption,
  making,
  uploading,
  disabled,
  onAlt,
  onCaption,
  onMake,
  onUpload,
  onRemove,
  onDownload
}: {
  image: FeaturedImage | null
  /** A link the browser can load (signed). */
  url: string | null
  alt: string
  caption: string
  making: boolean
  uploading: boolean
  disabled: boolean
  onAlt: (alt: string) => void
  onCaption: (caption: string) => void
  /** Resolves when the new image is in (or failed). */
  onMake: (direction: string) => Promise<void>
  /** Resolves when the author's picture is in (or failed). */
  onUpload: (file: File) => Promise<void>
  onRemove: () => void
  onDownload: () => void
}) {
  const [asking, setAsking] = useState(false)
  const [direction, setDirection] = useState('')
  const [dragging, setDragging] = useState(false)
  const altId = useId()
  const captionId = useId()
  const directionId = useId()
  const ready = image?.status === 'ready' && url
  const own = image?.status === 'ready' && image.origin === 'upload'
  const working = making || uploading

  const make = async () => {
    await onMake(direction.trim())
    setAsking(false)
    setDirection('')
  }

  const upload = async () => {
    const file = await choosePictureFile()
    if (file) await onUpload(file)
  }

  const canDrop = !disabled && !working
  const onDragOver = (event: DragEvent) => {
    if (!canDrop || !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    setDragging(true)
  }
  const onDrop = (event: DragEvent) => {
    setDragging(false)
    const file = event.dataTransfer.files?.[0]
    if (!canDrop || !file) return
    event.preventDefault()
    void onUpload(file)
  }

  return (
    <section
      aria-label="Featured image"
      className="space-y-3"
      onDragOver={onDragOver}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      {ready ? (
        <div className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element -- a signed link or data URL, not a static asset */}
          <img
            src={url}
            alt={alt}
            width={image.width}
            height={image.height}
            className={cn(
              'border-border aspect-video w-full rounded-xl border object-cover',
              (uploading || dragging) && 'opacity-50'
            )}
          />
          {own && (
            <span className="bg-surface/90 text-foreground absolute top-2 left-2 rounded-md px-2 py-0.5 text-xs font-medium shadow-xs">
              Your picture
            </span>
          )}
          {(uploading || dragging) && (
            <p className="bg-surface/90 text-foreground absolute inset-x-0 top-1/3 mx-auto w-max max-w-[90%] rounded-lg px-3 py-2 text-center text-sm shadow">
              {uploading
                ? 'Uploading your picture and writing its alt text…'
                : 'Drop to use this picture'}
            </p>
          )}
        </div>
      ) : (
        <div
          className={cn(
            'border-border bg-surface-hover/40 text-muted flex aspect-[16/6] w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed px-4 text-center text-sm',
            dragging && 'border-brand bg-brand/5 text-foreground'
          )}
        >
          <ImageIcon aria-hidden className="h-5 w-5" />
          {making
            ? 'Making the image… about a minute.'
            : uploading
              ? 'Uploading your picture and writing its alt text…'
              : dragging
                ? 'Drop to use this picture'
                : image?.status === 'failed'
                  ? `The image could not be made: ${image.error}`
                  : 'No featured image. Make one, or upload or drop your own.'}
        </div>
      )}

      {ready && (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor={altId} className="text-muted text-xs font-medium">
              Alt text (what the picture shows)
            </label>
            <TextField
              id={altId}
              value={alt}
              maxLength={BLOG_LIMITS.altText}
              disabled={disabled}
              onChange={event => onAlt(event.target.value)}
              placeholder="Describe the picture for screen readers and search"
              className="py-1.5"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={captionId} className="text-muted text-xs font-medium">
              Caption (optional)
            </label>
            <TextField
              id={captionId}
              value={caption}
              maxLength={BLOG_LIMITS.caption}
              disabled={disabled}
              onChange={event => onCaption(event.target.value)}
              className="py-1.5"
            />
          </div>
        </div>
      )}

      {asking ? (
        <form
          className="flex flex-wrap items-start gap-2"
          onSubmit={event => {
            event.preventDefault()
            void make()
          }}
        >
          <label htmlFor={directionId} className="sr-only">
            What should change in the picture?
          </label>
          <TextField
            id={directionId}
            autoFocus
            value={direction}
            maxLength={BLOG_LIMITS.instructions}
            onChange={event => setDirection(event.target.value)}
            placeholder={
              own
                ? 'What should it show? e.g. a warehouse at dawn (optional)'
                : 'What should change? e.g. warmer light, no people (optional)'
            }
            className="min-w-48 flex-1 basis-64 py-1"
          />
          <Button size="sm" type="submit" loading={making} disabled={disabled}>
            Make it
          </Button>
          <Button size="sm" variant="secondary" type="button" disabled={making} onClick={() => setAsking(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void upload()}
            loading={uploading}
            disabled={disabled || making}
          >
            <ImageUp aria-hidden className="h-3.5 w-3.5" />
            {own ? 'Upload another' : ready ? 'Replace with my picture' : 'Upload a picture'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setAsking(true)}
            loading={making}
            disabled={disabled || uploading}
          >
            {own ? (
              <Sparkles aria-hidden className="h-3.5 w-3.5" />
            ) : (
              <RefreshCw aria-hidden className="h-3.5 w-3.5" />
            )}
            {own ? 'Make one with AI' : ready ? 'Make again' : 'Make an image'}
          </Button>
          {ready && (
            <>
              <Button size="sm" variant="secondary" onClick={onDownload} disabled={working}>
                <Download aria-hidden className="h-3.5 w-3.5" />
                Download
              </Button>
              <Button size="sm" variant="secondary" onClick={onRemove} disabled={disabled || working}>
                <Trash2 aria-hidden className="h-3.5 w-3.5" />
                Remove
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  )
}
