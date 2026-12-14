'use client'

import { cn } from '@/lib/cn'

/** A video player sized to its rendered aspect ratio, within its container. */
export function FramedVideo({
  src,
  ratio,
  maxHeight,
  label,
  className
}: {
  src: string
  /** Width divided by height. */
  ratio: number
  maxHeight?: string
  label: string
  className?: string
}) {
  return (
    <video
      src={src}
      controls
      playsInline
      preload="metadata"
      aria-label={label}
      style={{ aspectRatio: String(ratio), maxHeight }}
      className={cn(
        'mx-auto block max-w-full bg-black object-contain',
        className
      )}
    />
  )
}
