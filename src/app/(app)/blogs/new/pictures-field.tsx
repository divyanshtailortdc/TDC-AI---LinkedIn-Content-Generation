'use client'

import { TextField } from '@/components/ui/field'
import { choosePictureFile, preparePicture } from '@/lib/blogs/picture-file'
import { BLOG_UPLOAD } from '@/lib/blogs/types'
import { cn } from '@/lib/cn'
import { ImagePlus, Loader2, X } from 'lucide-react'
import { useEffect, useRef, useState, type DragEvent } from 'react'
import { createBlog } from '../actions'

/**
 * The New blog form's own pictures: a featured image, and up to
 * BLOG_UPLOAD.formPictures for the text, each with what the author says it
 * shows. Each is shrunk in the browser when chosen, so the whole form fits
 * one request; the blog starts with them, and only the rest are made.
 */

export type FormPicture = { file: File; url: string; note: string }
export type FormPicturesValue = { featured: FormPicture | null; pictures: FormPicture[] }

export const NO_PICTURES: FormPicturesValue = { featured: null, pictures: [] }

/** Each picture's share of the form's request, after shrinking. */
const PICTURE_BYTES = Math.floor(BLOG_UPLOAD.formBytes / (BLOG_UPLOAD.formPictures + 1.25))

/**
 * Starts the blog with the form's fields and its pictures: the fields as
 * they are when there are none, else a FormData with them as JSON.
 */
export async function createWithPictures(value: FormPicturesValue, input: object) {
  const all = [value.featured, ...value.pictures].filter((p): p is FormPicture => p !== null)
  if (all.length === 0) return createBlog(input)
  const bytes = all.reduce((sum, p) => sum + p.file.size, 0)
  if (bytes > BLOG_UPLOAD.formBytes) {
    return {
      success: false as const,
      error: 'The pictures are too large together. Remove one, or add it in the editor once the piece is written.'
    }
  }
  const form = new FormData()
  form.set('input', JSON.stringify(input))
  if (value.featured) {
    form.set('featured', value.featured.file)
    form.set('featuredNote', value.featured.note)
  }
  for (const picture of value.pictures) {
    form.append('picture', picture.file)
    form.append('pictureNote', picture.note)
  }
  return createBlog(form)
}

export function PicturesField({
  value,
  onChange,
  onError
}: {
  value: FormPicturesValue
  onChange: (next: FormPicturesValue) => void
  /** Says why a chosen file cannot be used. */
  onError: (message: string) => void
}) {
  const [preparing, setPreparing] = useState<'featured' | 'picture' | null>(null)
  // Object URLs live as long as the form: revoked when it goes.
  const latest = useRef(value)
  useEffect(() => {
    latest.current = value
  }, [value])
  useEffect(
    () => () => {
      const { featured, pictures } = latest.current
      for (const p of [featured, ...pictures]) if (p) URL.revokeObjectURL(p.url)
    },
    []
  )

  const prepare = async (file: File, slot: 'featured' | 'picture') => {
    setPreparing(slot)
    try {
      const prepared = await preparePicture(file, PICTURE_BYTES)
      if ('error' in prepared) {
        onError(prepared.error)
        return
      }
      const picture = { file: prepared.file, url: URL.createObjectURL(prepared.file), note: '' }
      const current = latest.current
      if (slot === 'featured') {
        if (current.featured) URL.revokeObjectURL(current.featured.url)
        onChange({ ...current, featured: picture })
      } else if (current.pictures.length < BLOG_UPLOAD.formPictures) {
        onChange({ ...current, pictures: [...current.pictures, picture] })
      } else {
        URL.revokeObjectURL(picture.url)
      }
    } finally {
      setPreparing(null)
    }
  }

  const choose = async (slot: 'featured' | 'picture') => {
    const file = await choosePictureFile()
    if (file) await prepare(file, slot)
  }

  const removeFeatured = () => {
    if (value.featured) URL.revokeObjectURL(value.featured.url)
    onChange({ ...value, featured: null })
  }
  const removePicture = (index: number) => {
    const gone = value.pictures[index]
    if (gone) URL.revokeObjectURL(gone.url)
    onChange({ ...value, pictures: value.pictures.filter((_, i) => i !== index) })
  }

  const room = BLOG_UPLOAD.formPictures - value.pictures.length

  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <p className="text-foreground text-sm font-medium">Featured image</p>
        <p className="text-muted text-xs">
          Shown above the title and in link previews. Without one, a picture is made for the piece.
        </p>
        {value.featured ? (
          <PictureRow
            picture={value.featured}
            wide
            label="featured image"
            onNote={note => onChange({ ...value, featured: { ...value.featured!, note } })}
            onRemove={removeFeatured}
          />
        ) : (
          <DropButton
            label="Upload a featured image"
            busy={preparing === 'featured'}
            onChoose={() => void choose('featured')}
            onDropFile={file => void prepare(file, 'featured')}
          />
        )}
      </div>

      <div className="space-y-1.5">
        <p className="text-foreground text-sm font-medium">Pictures for the text</p>
        <p className="text-muted text-xs">
          Up to {BLOG_UPLOAD.formPictures}. Each goes in the section it fits best, with alt text and a
          caption written for it; fewer pictures are made to go with them.
        </p>
        {value.pictures.map((picture, i) => (
          <PictureRow
            key={picture.url}
            picture={picture}
            label={`picture ${i + 1}`}
            onNote={note =>
              onChange({
                ...value,
                pictures: value.pictures.map((p, j) => (j === i ? { ...p, note } : p))
              })
            }
            onRemove={() => removePicture(i)}
          />
        ))}
        {room > 0 && (
          <DropButton
            label={value.pictures.length === 0 ? 'Add a picture' : 'Add another picture'}
            busy={preparing === 'picture'}
            onChoose={() => void choose('picture')}
            onDropFile={file => void prepare(file, 'picture')}
          />
        )}
      </div>
    </div>
  )
}

function PictureRow({
  picture,
  label,
  wide = false,
  onNote,
  onRemove
}: {
  picture: FormPicture
  label: string
  wide?: boolean
  onNote: (note: string) => void
  onRemove: () => void
}) {
  return (
    <div className="border-border flex flex-col gap-3 rounded-xl border p-2.5 sm:flex-row sm:items-center">
      {/* eslint-disable-next-line @next/next/no-img-element -- a local preview of the chosen file */}
      <img
        src={picture.url}
        alt=""
        className={cn(
          'border-border shrink-0 rounded-lg border object-cover',
          wide ? 'aspect-video w-full sm:w-44' : 'aspect-[3/2] w-full sm:w-32'
        )}
      />
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <TextField
          aria-label={`What the ${label} shows (optional)`}
          value={picture.note}
          maxLength={BLOG_UPLOAD.note}
          onChange={event => onNote(event.target.value)}
          placeholder="What it shows (optional), e.g. our Pune warehouse team"
          className="min-w-0 flex-1 py-1.5"
        />
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove the ${label}`}
          className="text-muted hover:text-foreground hover:bg-surface-hover inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

function DropButton({
  label,
  busy,
  onChoose,
  onDropFile
}: {
  label: string
  busy: boolean
  onChoose: () => void
  onDropFile: (file: File) => void
}) {
  const [over, setOver] = useState(false)
  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    setOver(true)
  }
  const onDrop = (event: DragEvent) => {
    setOver(false)
    const file = event.dataTransfer.files?.[0]
    if (!file) return
    event.preventDefault()
    onDropFile(file)
  }
  return (
    <button
      type="button"
      onClick={onChoose}
      disabled={busy}
      onDragOver={onDragOver}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      className={cn(
        'border-border text-muted hover:text-foreground hover:border-muted/60 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-4 text-sm transition-colors disabled:cursor-wait',
        over && 'border-brand bg-brand/5 text-foreground'
      )}
    >
      {busy ? (
        <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
      ) : (
        <ImagePlus aria-hidden className="h-4 w-4" />
      )}
      {busy ? 'Preparing the picture…' : `${label}, or drop it here`}
      <span className="sr-only"> (JPEG, PNG or WebP)</span>
    </button>
  )
}
