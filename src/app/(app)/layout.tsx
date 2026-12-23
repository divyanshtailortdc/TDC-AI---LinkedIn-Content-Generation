import type { Metadata } from 'next'
import {
  AiSkillsProvider,
  DEFAULT_AI_SKILL_STATES
} from '@/components/ai-skills-context'
import { AssistantDrawer } from '@/components/assistant/assistant-launcher'
import { CommandPalette } from '@/components/command-palette'
import { MobileNavProvider } from '@/components/mobile-nav'
import { GettingStartedTour } from '@/components/onboarding/getting-started-tour'
import { OnboardingProvider } from '@/components/onboarding/onboarding-provider'
import { PublishingStatusProvider } from '@/components/publishing-header-button'
import { RefreshOnBack } from '@/components/refresh-on-back'
import { Sidebar } from '@/components/sidebar'
import { AppFooter } from '@/components/site/app-footer'
import { ToastContainer } from '@/components/toast-notification'
import { db } from '@/db'
import { ideasTable } from '@/db/schema'
import { HelpButton } from '@/docs/components/help-button'
import { isAICapable } from '@/lib/ai'
import { loadAllAiSkillStates } from '@/lib/ai-skills/server'
import { getIdentity, listIdentities } from '@/lib/identity'
import { loadOnboardingView } from '@/lib/onboarding/view'
import { activeProviderOf, configuredPlatformsFor } from '@/lib/publishing/config'
import { getCurrentConnections } from '@/lib/publishing/current-connection'
import { providerFor } from '@/lib/publishing/provider'
import { requireUser } from '@/lib/session'
import { SIDEBAR_COLLAPSED_COOKIE } from '@/lib/sidebar-pref'
import { and, count, eq } from 'drizzle-orm'
import { cookies } from 'next/headers'
import { Fragment } from 'react'

export const dynamic = 'force-dynamic'

/** Each page names itself ("Ideas"); the tab reads "Ideas · TDC Content Engine". */
export const metadata: Metadata = {
  title: { template: '%s · TDC Content Engine', default: 'TDC Content Engine' }
}
/**
 * Every page's server actions, and the runs and drafts they start with
 * `after()`, get Vercel's most (FUNCTION_MAX_DURATION_S in
 * src/lib/function-limit.ts); a literal, as segment config must be.
 */
export const maxDuration = 300

export default async function AppLayout({
  children
}: {
  children: React.ReactNode
}) {
  // Everything under this layout is signed-in only. The proxy already sent
  // visitors without a session cookie to /login; this is the real check.
  const user = await requireUser()
  // The identity being worked on; the user may own several.
  const [identity, identities] = await Promise.all([
    getIdentity(),
    listIdentities()
  ])
  // Through the identity's active provider: Buffer's networks, unless it
  // chose another (no database read when only Buffer is set up).
  const via = await activeProviderOf(user.id, identity?.id)
  const configuredPlatforms = configuredPlatformsFor(via).map(id => ({ id }))
  const [
    [{ pending = 0 } = {}],
    cookieStore,
    connections,
    onboarding,
    aiSkillStates
  ] = await Promise.all([
      // The badge on Ideas: what the active identity still has to approve.
      identity
        ? db
            .select({ pending: count() })
            .from(ideasTable)
            .where(
              and(
                eq(ideasTable.accountId, identity.id),
                eq(ideasTable.status, 'proposed')
              )
            )
        : [{ pending: 0 }],
      cookies(),
      // For a post's Publish controls (usePlatformPublishing): the active
      // identity's connections, never a token (and shared with Settings →
      // Integrations). Skipped when publishing is not set up, so the app does
      // not depend on its tables.
      configuredPlatforms.length > 0 && identity
        ? getCurrentConnections(identity.id)
        : [],
      // The getting-started progress: the first-run tour and the publish
      // review read it.
      loadOnboardingView(user.id, identity),
      // The identity's AI switches (Settings → Configurations): what they
      // turn off is hidden everywhere. A failed read (a database without
      // their migration) keeps the defaults rather than breaking every page.
      identity
        ? loadAllAiSkillStates(identity.id).then(
            r => r.states,
            err => {
              console.error('Could not read the AI skill switches:', err)
              return DEFAULT_AI_SKILL_STATES
            }
          )
        : DEFAULT_AI_SKILL_STATES
    ])
  const sidebarCollapsed =
    cookieStore.get(SIDEBAR_COLLAPSED_COOKIE)?.value === '1'

  return (
    // The AI switches reach every client component (the tree inside is not
    // re-indented, to keep this change small).
    <AiSkillsProvider states={aiSkillStates}>
    <MobileNavProvider>
      <OnboardingProvider key={identity?.id ?? 'none'} initial={onboarding}>
        <PublishingStatusProvider
          value={{
            platforms: configuredPlatforms.map(({ id }) => {
              const provider = providerFor(id, via)
              const connection = connections.find(c => c.platform === id)
              return {
                platform: provider.platform,
                status: connection?.status ?? null,
                name: connection?.name ?? null
              }
            })
          }}
        >
          {/* On a wide screen the open assistant gets a column of its own: the
            page narrows beside it instead of being covered (the docked
            variant in globals.css). */}
          <div
            data-app-shell
            className="flex h-dvh flex-col 2xl:has-[>[data-assistant-panel]:not([hidden])]:pr-120"
          >
            <div className="flex min-h-0 flex-1">
              <Sidebar
                hasIdentity={Boolean(identity)}
                identities={identities.map(
                  ({ id, name, handle, accountType }) => ({
                    id,
                    name,
                    handle,
                    accountType
                  })
                )}
                activeIdentityId={identity?.id ?? null}
                ideasToReview={pending}
                initialCollapsed={sidebarCollapsed}
                user={{ name: user.name, email: user.email }}
              />
              <main className="bg-background relative flex min-w-0 flex-1 flex-col overflow-y-auto">
                <RefreshOnBack>
                  {/* Switching identity reloads the page with router.refresh(),
                    which keeps client state: a form would still hold the
                    previous identity's values, and its Save would write them
                    into the new one. Keyed by identity, the page starts afresh
                    from the new identity's data. The key sits inside
                    RefreshOnBack so a Back-after-change reload it started
                    survives the switch. */}
                  <Fragment key={identity?.id ?? 'none'}>{children}</Fragment>
                </RefreshOnBack>
              </main>
            </div>
            <AppFooter />
            <ToastContainer />
            <HelpButton assistant={Boolean(identity) && isAICapable} />
            {/* Kavi, the content assistant, opened from the help button;
              keyed so switching identity opens the other identity's chats. */}
            {identity && isAICapable ? (
              <AssistantDrawer
                key={identity.id}
                identity={{ id: identity.id, name: identity.name }}
              />
            ) : null}
            <GettingStartedTour userId={user.id} />
            {/* ⌘K / Ctrl+K on every page: jump anywhere, start anything. */}
            <CommandPalette
              identities={identities.map(({ id, name }) => ({ id, name }))}
              activeIdentityId={identity?.id ?? null}
              aiCapable={isAICapable}
            />
          </div>
        </PublishingStatusProvider>
      </OnboardingProvider>
    </MobileNavProvider>
    </AiSkillsProvider>
  )
}
