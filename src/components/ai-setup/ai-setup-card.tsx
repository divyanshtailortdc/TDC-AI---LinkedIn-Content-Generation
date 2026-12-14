'use client'

import { ConfirmPopover } from '@/components/confirm-popover'
import {
  EMPTY_SUGGESTIONS,
  getSectionStatus,
  hasReviewableSuggestions,
  SECTION_LABELS,
  SETUP_SECTIONS
} from '@/lib/ai/skills/profile-setup/schema'
import { Lightbulb, ListChecks, RefreshCw, Sparkles, X } from 'lucide-react'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import { AnalyzeForm } from './analyze-form'
import {
  clearDraft,
  moveDraft,
  NEW_IDENTITY_KEY,
  saveDraft,
  updateDraftSuggestions,
  useIdentitySetupDraft
} from './draft-store'
import {
  pruneDraftAgainstSaved,
  ReviewSuggestionsDialog,
  StatusChip
} from './review-dialog'

type Urls = { linkedinUrl?: string | null; websiteUrl?: string | null }

const primaryButton =
  'bg-accent hover:bg-accent-hover text-background flex h-8 w-full items-center justify-center gap-1.5 rounded-lg px-3.5 text-[13px] font-semibold shadow-sm transition-colors'

/**
 * The "AI Suggestions" card beside the setup steps.
 *
 * With an `account` it works on that account's draft: View AI suggestions opens
 * the review window, where suggestions are edited and applied. (The create
 * page runs its own analysis; see identity/create-identity.tsx.)
 */
export function AiSetupCard({
  variant = 'rail',
  account,
  urls,
  accountType,
  accountTypeChosen = true,
  onAccountTypeChange
}: {
  /**
   * "rail" is the card beside most steps. "assistant" is a panel of its own.
   * "modal" is the Profile step's Reanalyze with AI button, which opens the
   * assistant in a modal.
   */
  variant?: 'rail' | 'assistant' | 'modal'
  account?: ({ id: string; accountType?: string } & Urls) | null
  /**
   * Create page only: the type shown so far, whether the user picked it, and
   * how an analysis changes it to the type its suggestions were written for.
   */
  accountType?: 'personal' | 'company'
  accountTypeChosen?: boolean
  onAccountTypeChange?: (value: 'personal' | 'company') => void
  /** Rail card on the create page only: the URLs typed into its form. */
  urls?: Urls
}) {
  const router = useRouter()
  const pathname = usePathname()
  const draftKey = account?.id ?? NEW_IDENTITY_KEY
  const draft = useIdentitySetupDraft(draftKey)
  const [reanalyzing, setReanalyzing] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const modalPanel = useRef<HTMLDivElement>(null)
  // The modal is put on document.body, which exists only after mount.
  const mounted = useHasMounted()

  // A draft made on the create page belongs to the account it just created.
  // Its profile was saved with the account, so only the other sections remain,
  // and they are shown for review right away.
  useEffect(() => {
    if (!account) return
    if (!window.location.search.includes('aiSetup=claim')) return
    moveDraft(NEW_IDENTITY_KEY, account.id)
    let hasRemaining = false
    updateDraftSuggestions(account.id, s => {
      const next = { ...s, profile: EMPTY_SUGGESTIONS.profile }
      hasRemaining = hasReviewableSuggestions(next)
      return next
    })
    if (hasRemaining) queueMicrotask(() => setReviewOpen(true))
    router.replace(pathname)
  }, [account, pathname, router])

  // A new analysis often repeats what is already saved (after applying, or
  // after a re-analysis). Those suggestions have nothing to apply, so they are
  // removed before the card offers a review of them.
  const accountId = account?.id
  const draftId = draft?.id
  useEffect(() => {
    if (accountId && draftId) void pruneDraftAgainstSaved(accountId)
  }, [accountId, draftId])

  const hasSuggestions = draft
    ? SETUP_SECTIONS.some(
        section =>
          getSectionStatus(draft.suggestions, section).state !== 'empty'
      )
    : false

  // Something the review window can apply. Knowledge facts and ideas left over
  // are acted on in the Knowledge step, so they do not keep this card on
  // "Apply Suggestions".
  const hasReviewable = draft
    ? hasReviewableSuggestions(draft.suggestions)
    : false

  // Everything was applied: nothing left to review. Waits for the review
  // dialog to close so its results stay on screen.
  useEffect(() => {
    if (account && draft && !hasSuggestions && !reviewOpen) {
      clearDraft(account.id)
    }
  }, [account, draft, hasSuggestions, reviewOpen])

  const showForm = !hasReviewable || reanalyzing
  const modal = variant === 'modal'
  const assistant = variant === 'assistant' || modal

  // The modal closes on Escape, and takes focus when it opens.
  useEffect(() => {
    if (!modalOpen) return
    modalPanel.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModalOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [modalOpen])

  const formUrls: Urls | undefined = !assistant && !account ? urls : undefined

  const card = (
    <section
      className={
        modal
          ? 'flex flex-col p-5'
          : `border-border bg-surface flex flex-col rounded-xl border p-5 shadow-xs ${
              assistant ? '' : 'xl:h-full'
            }`
      }
    >
      {assistant ? (
        <header className="flex items-center gap-2.5">
          <span className="bg-accent/10 text-accent flex h-8 w-8 shrink-0 items-center justify-center rounded-lg">
            <Sparkles className="h-4 w-4" />
          </span>
          <h2
            id={modal ? 'ai-profile-assistant-title' : undefined}
            className="text-foreground text-sm font-semibold"
          >
            AI Profile Assistant
          </h2>
          {modal && (
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              aria-label="Close"
              className="text-muted hover:bg-surface-hover hover:text-foreground ml-auto rounded-lg p-1.5"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </header>
      ) : (
        <h2 className="text-foreground flex shrink-0 items-center gap-2 text-sm font-semibold">
          <Sparkles className="text-accent h-4 w-4" />
          AI Suggestions
        </h2>
      )}

      {showForm ? (
        <>
          <p
            className={`text-muted shrink-0 text-xs leading-relaxed ${
              assistant ? 'mt-3' : 'mt-1.5 mb-4'
            }`}
          >
            {reanalyzing
              ? 'Update your details and generate new suggestions.'
              : assistant
                ? 'Add your profile details and links. AI will suggest fields for you to review.'
                : 'Add your company details. AI will suggest updates for you to review.'}
          </p>
          <AnalyzeForm
            variant={modal ? 'assistant' : variant}
            accountId={account?.id}
            // Re-analyze starts empty, not from what was analyzed last time,
            // and so do its links: the saved ones are a click away, so an
            // analysis of another company never reads the old one's site.
            defaultLinkedinUrl={account ? '' : urls?.linkedinUrl || ''}
            defaultWebsiteUrl={account ? '' : urls?.websiteUrl || ''}
            savedLinks={
              account
                ? { linkedinUrl: account.linkedinUrl, websiteUrl: account.websiteUrl }
                : undefined
            }
            urls={formUrls}
            accountType={
              account
                ? account.accountType === 'company'
                  ? 'company'
                  : 'personal'
                : (accountType ?? 'personal')
            }
            accountTypeLocked={Boolean(account)}
            accountTypeChosen={accountTypeChosen}
            onAccountTypeChosen={onAccountTypeChange}
            onAnalyzed={(analysis, input) => {
              saveDraft(draftKey, analysis, input)
              setReanalyzing(false)
            }}
            onCancel={hasReviewable ? () => setReanalyzing(false) : undefined}
          />
        </>
      ) : (
        <>
          <p className="text-muted mt-2.5 text-xs leading-relaxed">
            Suggestions are ready. Review them, choose what to keep, then
            apply. Nothing is saved until you do.
          </p>
          {draft && (
            <ul className="border-border divide-border mt-3 divide-y rounded-lg border">
              {SETUP_SECTIONS.map(section => {
                const status = getSectionStatus(draft.suggestions, section)
                if (status.state === 'empty') return null
                return (
                  <li
                    key={section}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <span className="text-foreground text-xs font-medium">
                      {SECTION_LABELS[section]}
                    </span>
                    <StatusChip status={status} />
                  </li>
                )
              })}
            </ul>
          )}
          <button
            type="button"
            onClick={() => {
              setModalOpen(false)
              setReviewOpen(true)
            }}
            className={`${primaryButton} mt-4`}
          >
            <ListChecks className="h-3.5 w-3.5" />
            View AI suggestions
          </button>
          <div className="border-border mt-4 flex items-center justify-between border-t pt-3">
            <button
              type="button"
              onClick={() => setReanalyzing(true)}
              className="text-muted hover:text-foreground inline-flex items-center gap-1 text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Re-analyze
            </button>
            <ConfirmPopover
              title="Discard these AI suggestions?"
              description={
                account
                  ? 'Your saved settings are not affected.'
                  : 'Anything already applied stays in the form.'
              }
              confirmLabel="Discard"
              onConfirm={() => clearDraft(draftKey)}
            >
              <button
                type="button"
                className="text-muted hover:text-foreground inline-flex items-center gap-1 text-xs"
              >
                <X className="h-3.5 w-3.5" />
                Discard
              </button>
            </ConfirmPopover>
          </div>
        </>
      )}
    </section>
  )

  return (
    <>
      {modal ? (
        <>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            title={hasReviewable ? 'AI suggestions are ready to review' : undefined}
            className="border-border bg-surface text-foreground hover:bg-surface-hover relative inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium whitespace-nowrap transition-colors"
          >
            <Sparkles className="text-accent h-3.5 w-3.5" />
            Reanalyze with AI
            {hasReviewable && (
              <span
                aria-label="Suggestions ready"
                className="bg-accent absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full"
              />
            )}
          </button>
          {/* Kept mounted while closed (hidden), so an analysis that is
              running finishes and is saved when the modal is closed. */}
          {mounted &&
            createPortal(
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="ai-profile-assistant-title"
                aria-hidden={!modalOpen}
                className={`fixed inset-0 z-50 items-center justify-center bg-black/70 p-4 backdrop-blur-xs ${
                  modalOpen ? 'flex' : 'hidden'
                }`}
                onClick={e => {
                  if (e.target === e.currentTarget) setModalOpen(false)
                }}
              >
                <div
                  ref={modalPanel}
                  tabIndex={-1}
                  className="border-border bg-surface max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border shadow-2xl outline-none"
                >
                  {card}
                </div>
              </div>,
              document.body
            )}
        </>
      ) : (
        <div className="space-y-4">{card}</div>
      )}

      {account && reviewOpen && draft && (
        <ReviewSuggestionsDialog
          key={draft.id}
          accountId={account.id}
          draft={draft}
          onClose={() => setReviewOpen(false)}
        />
      )}
    </>
  )
}


