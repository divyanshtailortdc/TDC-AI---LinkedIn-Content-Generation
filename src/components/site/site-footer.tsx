import { AuthLogo } from '@/components/auth/auth-logo'
import { PlatformMark } from '@/components/platform-mark'
import { DOCS_PATH } from '@/docs/nav'
import { PLATFORM_IDS, PLATFORMS, type PlatformId } from '@/lib/platforms'
import { SITE_PATH } from '@/lib/site'
import { ShieldCheck } from 'lucide-react'
import Link from 'next/link'
import { FooterCopyright } from './app-footer'
import { YouTubeMark } from './mock-parts'
import { SITE_NAV } from './site-nav'

/**
 * Public-page footers: the marketing website (`SiteFooter`) and the help
 * pages (`CompactFooter`). The signed-in app shell uses `AppFooter` in
 * `./app-footer.tsx`.
 */

type FooterLink = { label: string; href: string }
type FooterColumn = { title: string; links: FooterLink[] }
type FooterVariant = 'full' | 'compact'

const LINK_CLASS = 'text-muted hover:text-foreground text-sm transition-colors'

const TAGLINE =
  'Social posts researched, drafted and designed for you, and published only when you say so.'

const SOCIAL_PLATFORMS = PLATFORM_IDS.filter(
  (id): id is Exclude<PlatformId, 'youtube'> => id !== 'youtube'
).map(id => PLATFORMS[id])

const SITE_SECTION_LINKS: FooterLink[] = SITE_NAV.filter(item =>
  item.href.startsWith('#')
)

const HELP_LINKS: FooterLink[] = [
  { label: 'Documentation', href: DOCS_PATH },
  { label: 'Quick Start', href: `${DOCS_PATH}/getting-started` },
  { label: 'Troubleshooting', href: `${DOCS_PATH}/help/troubleshooting` },
  { label: 'FAQ', href: `${DOCS_PATH}/help/faq` }
]

/** The website's sections when linked from outside `/welcome`. */
const PRODUCT_LINKS: FooterLink[] = [
  { label: 'Website', href: SITE_PATH },
  ...SITE_SECTION_LINKS.filter(item => item.href !== '#faq').map(item => ({
    label: item.label,
    href: `${SITE_PATH}${item.href}`
  }))
]

const COMPACT_COLUMNS: FooterColumn[] = [
  { title: 'Product', links: PRODUCT_LINKS },
  { title: 'Help', links: HELP_LINKS }
]

const VARIANTS: Record<
  FooterVariant,
  {
    footer: string
    grid: string
    brand: string
    logo: string
    tagline: string
    list: string
    bottom: string
    copyright?: string
  }
> = {
  full: {
    footer: 'border-border bg-background border-t',
    grid: 'mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1.4fr_repeat(3,1fr)]',
    brand: 'space-y-4',
    logo: 'h-8 w-auto',
    tagline: 'text-muted max-w-xs text-sm leading-relaxed',
    list: 'mt-4 space-y-2.5',
    bottom:
      'mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6 sm:flex-row sm:items-center sm:justify-between sm:px-6',
    copyright: 'text-muted text-sm'
  },
  compact: {
    footer: 'border-border text-muted shrink-0 border-t',
    grid: 'grid gap-8 px-4 py-8 sm:grid-cols-[minmax(0,1.6fr)_repeat(2,minmax(0,1fr))] sm:px-8',
    brand: 'space-y-3',
    logo: 'h-7 w-auto',
    tagline: 'max-w-sm text-sm leading-relaxed',
    list: 'mt-3 space-y-2',
    bottom:
      'flex flex-col gap-3 px-4 py-4 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-8'
  }
}

/** The networks posts are written for. */
function WorksWith() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="text-muted text-sm">Works with</span>
      <ul className="flex flex-wrap items-center gap-2.5">
        {SOCIAL_PLATFORMS.map(platform => (
          <li key={platform.id} title={platform.name}>
            <PlatformMark platform={platform.id} className="h-4.5 w-4.5" />
            <span className="sr-only">{platform.name}</span>
          </li>
        ))}
        <li title="YouTube Shorts">
          <YouTubeMark className="h-4.5 w-4.5" />
          <span className="sr-only">YouTube Shorts</span>
        </li>
      </ul>
    </div>
  )
}

function FooterShell({
  variant,
  columns
}: {
  variant: FooterVariant
  columns: FooterColumn[]
}) {
  const styles = VARIANTS[variant]

  return (
    <footer className={styles.footer}>
      <div className={styles.grid}>
        <div className={styles.brand}>
          <AuthLogo className={styles.logo} priority={false} />
          <p className={styles.tagline}>{TAGLINE}</p>
          <p className="text-muted flex items-start gap-2 text-sm leading-relaxed">
            <ShieldCheck
              aria-hidden
              className="text-brand-strong mt-0.5 h-4 w-4 shrink-0"
            />
            Nothing is published until you approve it.
          </p>
        </div>
        {columns.map(column => (
          <nav key={column.title} aria-label={column.title}>
            <p className="text-foreground text-sm font-semibold">
              {column.title}
            </p>
            <ul className={styles.list}>
              {column.links.map(link => (
                <li key={link.label}>
                  <Link href={link.href} className={LINK_CLASS}>
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="border-border border-t">
        <div className={styles.bottom}>
          <FooterCopyright className={styles.copyright} />
          <WorksWith />
        </div>
      </div>
    </footer>
  )
}

/** The website's footer: what it is, its sections, help, and the way in. */
export function SiteFooter({ start }: { start: FooterLink }) {
  const columns: FooterColumn[] = [
    { title: 'Product', links: SITE_SECTION_LINKS },
    { title: 'Help', links: HELP_LINKS },
    {
      title: 'Account',
      links:
        start.href === '/signup'
          ? [{ label: 'Sign in', href: '/login' }, start]
          : [start]
    }
  ]

  return <FooterShell variant="full" columns={columns} />
}

/** For the help pages: what it is, a few links, and the credit. */
export function CompactFooter() {
  return <FooterShell variant="compact" columns={COMPACT_COLUMNS} />
}
