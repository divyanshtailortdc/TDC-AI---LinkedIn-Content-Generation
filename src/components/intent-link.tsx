'use client'

import Link from 'next/link'
import { useState, type ComponentProps } from 'react'

/**
 * A Link that prefetches its page once the pointer or focus reaches it, not
 * as soon as it is on screen, as the sidebar's links do. For pages with many
 * links (the Dashboard): prefetching every one on sight downloaded each linked
 * page's code at every visit, about 300 kB there.
 */
export function IntentLink(props: Omit<ComponentProps<typeof Link>, 'prefetch'>) {
  const [intent, setIntent] = useState(false)
  const show = () => setIntent(true)
  return (
    <Link
      {...props}
      prefetch={intent ? null : false}
      onMouseEnter={event => {
        show()
        props.onMouseEnter?.(event)
      }}
      onFocus={event => {
        show()
        props.onFocus?.(event)
      }}
      onTouchStart={event => {
        show()
        props.onTouchStart?.(event)
      }}
    />
  )
}
