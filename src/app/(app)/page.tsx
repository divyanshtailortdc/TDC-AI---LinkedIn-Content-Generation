import type { Metadata } from 'next'
import { buttonClassName } from '@/components/button'
import { PageHeader } from '@/components/page-header'
import { StatTile } from '@/components/ui/stat-tile'
import { StatusChip } from '@/components/ui/status-chip'
import { TimeAgo } from '@/components/ui/time-ago'
import { FOCUS_RING } from '@/components/ui/tone'
import {
  UsageSummaryCards,
  UsageSummarySkeleton
} from '@/components/usage-summary-cards'
import { accountsTable } from '@/db/schema'
import { isAICapable } from '@/lib/ai'
import { adminUserIds } from '@/lib/auth'
import { getCapabilities, type Capability } from '@/lib/capabilities'
import { cn } from '@/lib/cn'
import { getIdentity, IDENTITY_PATH } from '@/lib/identity'
import { initialsOf } from '@/lib/initials'
import { isAdminUser } from '@/lib/roles'
import { getAccountUsageSummary } from '@/lib/run-spend'
import { requireUser } from '@/lib/session'
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BookOpenText,
  CalendarDays,
  CalendarPlus,
  Check,
  ChevronRight,
  Clapperboard,
  ImagePlus,
  Inbox,
  Lightbulb,
  type LucideIcon,
  UserRound,
  WandSparkles
} from 'lucide-react'
import { IntentLink } from '@/components/intent-link'
import { Suspense, type ReactNode } from 'react'
import { env } from '~/env'
import { loadDashboard, type RecentRun } from './dashboard-data'
import { AskAssistantAction, UpNextList } from './dashboard-parts'
import { runStatusDisplay, triggerLabel } from './runs/run-display'

// Written out: the (app) layout's title template does not apply to a page in
// its own segment.
export const metadata: Metadata = {
  title: { absolute: 'Dashboard · TDC Content Engine' }
}

export const dynamic = 'force-dynamic'

/** Opens the Ideas page with Generate ideas' run picker open. */
const GENERATE_IDEAS_HREF = '/ideas?generate=1'

export default async function DashboardPage() {
  const [user, account] = await Promise.all([requireUser(), getIdentity()])
  // Which services the server has keys for is for whoever runs it: admins,
  // and everyone on a development or staging server.
  const capabilities =
    env.APP_ENV !== 'production' || isAdminUser(user, adminUserIds)
      ? getCapabilities()
      : null

  if (!account) {
    // A new user: creating the identity comes first, and the first-run tour
    // (src/components/onboarding/getting-started-tour.tsx) points at it.
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PageHeader title="Dashboard" description="Your content generation workspace" />
        <div className="clear-help-button bg-background flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto max-w-6xl space-y-6">
            <CreateIdentityCard />
            {capabilities && <CapabilityPanel capabilities={capabilities} />}
          </div>
        </div>
      </div>
    )
  }

  const data = await loadDashboard(account.id)
  const caughtUp =
    data.ideasToReview + data.postsToReview + data.readyToSchedule === 0

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title="Dashboard"
        description={`What needs you for ${account.name}`}
        actions={
          isAICapable ? (
            <IntentLink
              href={GENERATE_IDEAS_HREF}
              className={buttonClassName({ className: 'shrink-0' })}
            >
              <WandSparkles aria-hidden className="h-4 w-4" />
              <span className="hidden sm:inline">Generate ideas</span>
              <span className="sr-only sm:hidden">Generate ideas</span>
            </IntentLink>
          ) : null
        }
      />

      <div className="clear-help-button bg-background flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-7xl space-y-6">
          {data.publishFailures > 0 && (
            <PublishFailureNotice count={data.publishFailures} />
          )}

          <section aria-labelledby="needs-you-heading">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2
                id="needs-you-heading"
                className="text-foreground text-sm font-semibold tracking-tight"
              >
                Needs you
              </h2>
              {caughtUp && (
                <p className="text-muted flex items-center gap-1.5 text-xs">
                  <Check aria-hidden className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  All caught up
                </p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatTile
                label="Ideas to review"
                value={data.ideasToReview}
                hint={
                  data.ideasToReview > 0
                    ? 'Approve the ones worth writing'
                    : 'None waiting'
                }
                icon={Lightbulb}
                tone={data.ideasToReview > 0 ? 'warning' : 'neutral'}
                href="/ideas?status=proposed"
              />
              <StatTile
                label="Posts to review"
                value={data.postsToReview}
                hint={
                  data.postsToReview > 0
                    ? 'Read, edit and approve'
                    : 'None waiting'
                }
                icon={Inbox}
                tone={data.postsToReview > 0 ? 'warning' : 'neutral'}
                href="/posts?status=awaiting_review"
              />
              <StatTile
                label="Ready to schedule"
                value={data.readyToSchedule}
                hint={
                  data.readyToSchedule > 0
                    ? 'Approved, with no day yet'
                    : 'Nothing waiting for a day'
                }
                icon={CalendarPlus}
                tone={data.readyToSchedule > 0 ? 'info' : 'neutral'}
                href="/schedule"
              />
              <StatTile
                label="Blog drafts"
                value={data.blogDrafts}
                hint={
                  data.blogsWriting > 0
                    ? `${data.blogsWriting} being written now`
                    : data.blogDrafts > 0
                      ? 'Ready to edit and publish'
                      : 'None in draft'
                }
                icon={BookOpenText}
                tone={data.blogsWriting > 0 ? 'brand' : 'neutral'}
                href="/blogs"
              />
            </div>
          </section>

          <div className="grid gap-6 lg:grid-cols-3">
            <div className="min-w-0 space-y-6 lg:col-span-2">
              <Panel
                title="Up next"
                icon={CalendarDays}
                link={{ href: '/schedule', label: 'Open schedule' }}
              >
                {data.upNext.length > 0 ? (
                  <UpNextList posts={data.upNext} />
                ) : (
                  <PanelEmpty>
                    Nothing is planned for the coming days. Give approved posts
                    a day on the Schedule and they show here.
                  </PanelEmpty>
                )}
              </Panel>

              <Panel
                title="Recent runs"
                icon={WandSparkles}
                link={{ href: '/runs', label: 'All runs' }}
              >
                {data.recentRuns.length > 0 ? (
                  <RecentRunsList runs={data.recentRuns} />
                ) : (
                  <PanelEmpty>
                    No runs yet. A run researches your goals and proposes post
                    ideas for you to review.
                    {isAICapable && (
                      <IntentLink
                        href={GENERATE_IDEAS_HREF}
                        className="text-foreground mt-2 inline-flex items-center gap-1 font-medium hover:underline"
                      >
                        Generate your first ideas
                        <ArrowRight aria-hidden className="h-3.5 w-3.5" />
                      </IntentLink>
                    )}
                  </PanelEmpty>
                )}
              </Panel>
            </div>

            <div className="min-w-0 space-y-6">
              <QuickActions aiCapable={isAICapable} />
              <AccountCard account={account} />
            </div>
          </div>

          <Suspense fallback={<UsageSummarySkeleton />}>
            <AccountUsage accountId={account.id} />
          </Suspense>

          {capabilities && <CapabilityPanel capabilities={capabilities} />}
        </div>
      </div>
    </div>
  )
}

/** A dashboard card: a titled list with a link to its page. */
function Panel({
  title,
  icon: Icon,
  link,
  children
}: {
  title: string
  icon: LucideIcon
  link?: { href: string; label: string }
  children: ReactNode
}) {
  return (
    <section className="border-border bg-surface overflow-hidden rounded-2xl border shadow-xs">
      <div className="border-border flex items-center justify-between gap-3 border-b px-5 py-3.5">
        <h2 className="text-foreground flex items-center gap-2 text-sm font-semibold tracking-tight">
          <Icon aria-hidden className="text-muted h-4 w-4" />
          {title}
        </h2>
        {link && (
          <IntentLink
            href={link.href}
            className={cn(
              'text-muted hover:text-foreground inline-flex items-center gap-1 rounded text-xs font-medium transition-colors',
              FOCUS_RING
            )}
          >
            {link.label}
            <ArrowRight aria-hidden className="h-3.5 w-3.5" />
          </IntentLink>
        )}
      </div>
      {children}
    </section>
  )
}

function PanelEmpty({ children }: { children: ReactNode }) {
  return <div className="text-muted px-5 py-6 text-sm leading-relaxed">{children}</div>
}

/** Posts that could not be published: the one thing on the page that is wrong. */
function PublishFailureNotice({ count }: { count: number }) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-2xl border border-red-500/30 bg-red-500/5 p-4 sm:flex-row sm:items-center"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-500/10 text-red-600 dark:text-red-400">
        <AlertTriangle aria-hidden className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-foreground text-sm font-semibold">
          {count === 1
            ? '1 post could not be published'
            : `${count} posts could not be published`}
        </p>
        <p className="text-muted text-xs">
          Open the post to see what went wrong, then try again or reschedule it.
        </p>
      </div>
      <IntentLink
        href="/schedule"
        className={buttonClassName({ variant: 'secondary', className: 'shrink-0' })}
      >
        Open schedule
      </IntentLink>
    </div>
  )
}

function RecentRunsList({ runs }: { runs: RecentRun[] }) {
  return (
    <ul className="divide-border divide-y">
      {runs.map(run => {
        const status = runStatusDisplay(run.status)
        return (
          <li key={run.id}>
            <IntentLink
              href={`/runs/${run.id}`}
              className={cn(
                'hover:bg-surface-hover group flex items-center gap-3 px-5 py-3 transition-colors',
                FOCUS_RING
              )}
            >
              <StatusChip tone={status.tone} spinning={status.spinning} size="xs">
                {status.label}
              </StatusChip>
              <p className="text-foreground min-w-0 flex-1 truncate text-sm">
                {triggerLabel(run.trigger)} run
                <span className="text-muted">
                  {' · '}
                  {run.ideas === 1 ? '1 idea' : `${run.ideas} ideas`}
                </span>
              </p>
              <TimeAgo value={run.createdAt} className="text-muted shrink-0 text-xs" />
              <ChevronRight
                aria-hidden
                className="text-muted h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5"
              />
            </IntentLink>
          </li>
        )
      })}
    </ul>
  )
}

const ACTION_ROW =
  'hover:bg-surface-hover flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors ' +
  FOCUS_RING

/** The ways to make something new, one click from home. */
function QuickActions({ aiCapable }: { aiCapable: boolean }) {
  const actions: Array<{
    href: string
    title: string
    description: string
    icon: LucideIcon
  }> = [
    ...(aiCapable
      ? [
          {
            href: GENERATE_IDEAS_HREF,
            title: 'Generate ideas',
            description: 'Research your goals and propose posts',
            icon: WandSparkles
          }
        ]
      : []),
    {
      href: '/posts/new',
      title: 'Post from a photo or video',
      description: 'A post for each platform from what it shows',
      icon: ImagePlus
    },
    {
      href: '/posts/new/short-video',
      title: 'Short video',
      description: 'Your clips made into a Reel or Short',
      icon: Clapperboard
    },
    {
      href: '/blogs/new',
      title: 'Blog or article',
      description: 'Researched, SEO-ready, in your voice',
      icon: BookOpenText
    }
  ]
  return (
    <section className="border-border bg-surface rounded-2xl border p-2 shadow-xs">
      <h2 className="text-foreground px-3 pt-2.5 pb-1.5 text-sm font-semibold tracking-tight">
        Create
      </h2>
      <ul>
        {actions.map(({ href, title, description, icon: Icon }) => (
          <li key={href}>
            <IntentLink href={href} className={ACTION_ROW}>
              <span className="bg-surface-hover text-foreground flex h-9 w-9 shrink-0 items-center justify-center rounded-lg">
                <Icon aria-hidden className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="text-foreground block text-sm font-medium">{title}</span>
                <span className="text-muted block truncate text-xs">{description}</span>
              </span>
              <ChevronRight aria-hidden className="text-muted h-4 w-4 shrink-0" />
            </IntentLink>
          </li>
        ))}
        {aiCapable && (
          <li>
            <AskAssistantAction className={ACTION_ROW} />
          </li>
        )}
      </ul>
    </section>
  )
}

/** Before there is an identity, the one thing to do. */
function CreateIdentityCard() {
  return (
    <section className="flex flex-col items-start gap-4 rounded-2xl border border-border bg-surface p-6 shadow-xs sm:flex-row sm:items-center">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent">
        <UserRound className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
          Welcome! Start by creating your identity
        </h2>
        <p className="mt-0.5 text-sm text-muted">
          Who you post as and where. Then generate your first post ideas.
        </p>
      </div>
      <IntentLink
        href={IDENTITY_PATH}
        data-tour="create-identity"
        className={buttonClassName({ className: 'shrink-0 font-semibold' })}
      >
        Create your identity
        <ArrowRight className="h-4 w-4" />
      </IntentLink>
    </section>
  )
}

/**
 * All-time usage adds up every AI call made for the identity (the usage
 * ledger), so it streams in on its own rather than holding the rest of the
 * dashboard until it is done.
 */
async function AccountUsage({ accountId }: { accountId: string }) {
  return <UsageSummaryCards {...await getAccountUsageSummary(accountId)} />
}

/**
 * The services this server has keys for. Only admins see it (and everyone
 * outside production): customers cannot act on it.
 */
function CapabilityPanel({ capabilities }: { capabilities: Capability[] }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-border bg-surface shadow-xs">
      <div className="border-b border-border px-5 py-4">
        <h2 className="text-sm font-semibold tracking-tight text-foreground">Capabilities</h2>
        <p className="mt-0.5 text-xs text-muted">
          Based on the keys present in{' '}
          <code className="rounded bg-surface-hover px-1.5 py-0.5 font-mono text-[11px]">
            .env
          </code>
          . Shown to admins only.
        </p>
      </div>
      <div className="divide-y divide-border">
        {capabilities.map((cap) => (
          <div key={cap.name} className="flex items-center gap-4 px-5 py-3.5">
            {cap.status === 'live' ? (
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                <Check className="h-3 w-3" strokeWidth={3} />
              </span>
            ) : (
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400">
                <AlertCircle className="h-3 w-3" />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">{cap.name}</p>
              <p className="text-xs text-muted">{cap.description}</p>
            </div>
            {cap.status === 'live' ? (
              <span className="shrink-0 text-xs font-medium text-muted">Active</span>
            ) : (
              <span className="shrink-0 rounded bg-surface-hover px-2 py-0.5 font-mono text-xs text-muted">
                {cap.missingKey} not set
              </span>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

type Account = typeof accountsTable.$inferSelect

/**
 * Who the workspace writes for.
 */
function AccountCard({ account }: { account: Account }) {
  const initials = initialsOf(account.name)

  return (
    <section className="rounded-2xl border border-border bg-surface p-5 shadow-xs">
      <h2 className="sr-only">Your identity</h2>
      <div className="flex items-start gap-3.5">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-background">
          {initials}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <IntentLink
              href={IDENTITY_PATH}
              className="truncate font-semibold tracking-tight text-foreground transition-colors hover:text-muted"
            >
              {account.name}
            </IntentLink>
            <span className="shrink-0 rounded-full bg-surface-hover px-2 py-0.5 text-[11px] capitalize text-muted">
              {account.accountType}
            </span>
          </div>
          <p className="mt-0.5 line-clamp-2 text-sm text-muted">{account.headline}</p>
        </div>
        <IntentLink
          href={IDENTITY_PATH}
          className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-lg px-2.5 text-xs font-semibold text-muted transition-colors hover:bg-surface-hover hover:text-foreground"
        >
          Edit
        </IntentLink>
      </div>
    </section>
  )
}
