'use client'

import { useStepView } from '@/components/account-setup/setup-frame'
import { ConfirmPopover } from '@/components/confirm-popover'
import { Pagination } from '@/components/pagination'
import {
  updateDraftSuggestions,
  useIdentitySetupDraft
} from '@/components/ai-setup/draft-store'
import { ProvenanceBadge } from '@/components/ai-setup/prefill-banner'
import { showToast } from '@/components/toast-notification'
import { TextArea, TextField } from '@/components/ui/field'
import {
  EMPTY_SUGGESTIONS
} from '@/lib/ai/skills/profile-setup/schema'
import { PAGE_SIZE, paginate } from '@/lib/pagination'
import { normalizeUrlForCompare } from '@/lib/urls'
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Globe,
  Layers,
  Loader2,
  Quote,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  deleteKnowledgeDocument,
  deleteWritingExampleImport,
  fetchWritingExamplePreview,
  fetchUrlPreview,
  saveWritingExamples,
  saveKnowledgeDocument
} from './actions'

type KnowledgeDoc = {
  id: string
  title: string
  sourceType: string
  sourceUrl: string | null
  summary: string | null
  keyClaims: Array<{ claim: string; quote: string; confidence?: number }> | null
  wordCount?: number
  createdAt: Date | string
  /** Saved news past its age: kept, but no longer used for ideas (isOldNews). */
  oldNews?: boolean
}

type WritingExampleImport = {
  id: string
  sourceUrl: string | null
  sourceTitle: string
  sourceProvider: string
  examples: string[]
  isActive: boolean
  updatedAt: Date | string
}

type WritingExamplePreview = {
  url: string | null
  title: string
  content: string
  wordCount: number
}

function splitWritingExamples(content: string): string[] {
  return content
    .split(/^\s*(?:---+|===+|_{3,})\s*$/m)
    .map(example => example.trim())
    .filter(example => example.length > 20)
}

export function KnowledgeClient({
  accountId,
  initialDocs,
  initialWritingExampleImports
}: {
  accountId: string
  initialDocs: KnowledgeDoc[]
  initialWritingExampleImports: WritingExampleImport[]
}) {
  const [tab, setTab] = useState<'url' | 'artifact'>('url')

  // The document list, newest first, a page at a time. A document added by
  // any of the forms below lands at the top, so the list goes back to its
  // first page to show it. A page emptied by a deletion shows the last page.
  const [docPage, setDocPage] = useState(1)
  const newestDocId = initialDocs[0]?.id
  const [shownNewestDocId, setShownNewestDocId] = useState(newestDocId)
  if (newestDocId !== shownNewestDocId) {
    setShownNewestDocId(newestDocId)
    setDocPage(1)
  }
  const { rows: pageDocs, pageInfo: docPageInfo } = paginate(
    initialDocs,
    docPage,
    PAGE_SIZE
  )
  const docListRef = useRef<HTMLElement>(null)

  // URL state
  const [inputUrl, setInputUrl] = useState('')
  const [isFetchingUrl, setIsFetchingUrl] = useState(false)
  // The preview keeps the URL it was fetched from: the input can be edited, or
  // refilled by "Use this URL", after the fetch starts, and saving its value
  // stored one page's content under another page's URL.
  const [urlPreview, setUrlPreview] = useState<{
    url: string
    title: string
    content: string
    wordCount: number
  } | null>(null)

  // Artifact state
  const [artifactTitle, setArtifactTitle] = useState('')
  const [artifactContent, setArtifactContent] = useState('')

  // Public AI chat import, kept separate from factual knowledge documents.
  const [writingExampleMode, setWritingExampleMode] = useState<'link' | 'paste'>('link')
  const [writingExampleUrl, setWritingExampleUrl] = useState('')
  const [writingExamplePreview, setWritingExamplePreview] =
    useState<WritingExamplePreview | null>(null)
  const [isFetchingWritingExamples, setIsFetchingWritingExamples] = useState(false)
  const [pastedExampleTitle, setPastedExampleTitle] = useState('')
  const [pastedExampleContent, setPastedExampleContent] = useState('')

  // Action status
  const [isSaving, setIsSaving] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expandedDocId, setExpandedDocId] = useState<string | null>(null)
  // The open document's claims, a page at a time; another document opens on
  // its first page.
  const [claimPage, setClaimPage] = useState(1)
  const [claimsDocId, setClaimsDocId] = useState(expandedDocId)
  if (expandedDocId !== claimsDocId) {
    setClaimsDocId(expandedDocId)
    setClaimPage(1)
  }

  // AI setup suggestions. Picking one only fills the inputs below; the normal
  // fetch, extract and save steps still run, and still need a click.
  const draft = useIdentitySetupDraft(accountId)
  const aiKnowledge = draft?.suggestions.knowledge
  const hasAiKnowledge = Boolean(
    aiKnowledge &&
      (aiKnowledge.sources.length > 0 ||
        aiKnowledge.facts.length > 0 ||
        aiKnowledge.suggestedAdditions.length > 0)
  )
  // The facts found can run past a page, so they show a page at a time too.
  // A new analysis replaces them: the new facts open on their first page.
  const [factPage, setFactPage] = useState(1)
  const [shownFacts, setShownFacts] = useState(aiKnowledge?.facts)
  if (aiKnowledge?.facts !== shownFacts) {
    setShownFacts(aiKnowledge?.facts)
    setFactPage(1)
  }
  const { rows: pageFacts, pageInfo: factPageInfo } = paginate(
    aiKnowledge?.facts ?? [],
    factPage,
    PAGE_SIZE
  )
  const factListRef = useRef<HTMLDivElement>(null)
  const savedUrls = new Set(
    initialDocs
      .map(d => d.sourceUrl)
      .filter((u): u is string => Boolean(u))
      .map(normalizeUrlForCompare)
  )
  // Facts alone are not an unsaved change: they have their own Save button.
  const hasPendingAiKnowledge = Boolean(
    aiKnowledge &&
      (aiKnowledge.sources.length > 0 ||
        aiKnowledge.suggestedAdditions.length > 0)
  )

  // A source that is already in the knowledge base is done: leaving it in the
  // draft would keep the step marked as having unsaved suggestions.
  const savedSourceKey = initialDocs
    .map(d => d.sourceUrl)
    .filter((u): u is string => Boolean(u))
    .map(normalizeUrlForCompare)
    .join('|')
  useEffect(() => {
    if (!aiKnowledge?.sources.some(s => s.url && savedUrls.has(normalizeUrlForCompare(s.url)))) return
    updateDraftSuggestions(accountId, s => ({
      ...s,
      knowledge: {
        ...s.knowledge,
        sources: s.knowledge.sources.filter(
          src => !src.url || !savedUrls.has(normalizeUrlForCompare(src.url))
        )
      }
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- savedSourceKey stands for savedUrls
  }, [accountId, aiKnowledge, savedSourceKey])

  // Takes a suggestion off the draft once its document is saved.
  const clearSavedSuggestion = (saved: { url?: string; title?: string }) =>
    updateDraftSuggestions(accountId, s => ({
      ...s,
      knowledge: {
        ...s.knowledge,
        sources: s.knowledge.sources.filter(
          src =>
            !saved.url ||
            !src.url ||
            normalizeUrlForCompare(src.url) !== normalizeUrlForCompare(saved.url)
        ),
        suggestedAdditions: s.knowledge.suggestedAdditions.filter(
          addition =>
            !saved.title ||
            addition.split(':')[0]!.slice(0, 120).trim() !== saved.title.trim()
        )
      }
    }))

  // The facts the AI found, saved as one document so none are lost.
  const handleSaveFacts = async () => {
    if (!aiKnowledge || aiKnowledge.facts.length === 0) return
    setError(null)
    setIsSaving(true)
    try {
      const saved = await saveKnowledgeDocument({
        accountId,
        title: 'Facts from your AI setup',
        sourceType: 'artifact',
        content: aiKnowledge.facts
          .map(f => `${f.statement}\n"${f.quote}" (${f.source})`)
          .join('\n\n')
      })
      if (!saved.success) throw new Error(saved.error)
      updateDraftSuggestions(accountId, s => ({
        ...s,
        knowledge: { ...s.knowledge, facts: [] }
      }))
      showToast({
        type: 'success',
        title: 'Facts Saved',
        message: 'The facts were saved to your knowledge base.'
      })
    } catch (err: any) {
      setError(err.message || 'Failed to save facts')
      showToast({
        type: 'error',
        title: 'Save Failed',
        message: err.message || 'Failed to save facts'
      })
    } finally {
      setIsSaving(false)
    }
  }

  const handleFetchUrl = async () => {
    if (!inputUrl.trim()) {
      showToast({
        type: 'error',
        title: 'URL Required',
        message: 'Please enter a webpage URL to fetch and extract.'
      })
      return
    }
    setError(null)
    setIsFetchingUrl(true)
    setUrlPreview(null)

    const url = inputUrl
    try {
      const res = await fetchUrlPreview(url)
      if (res.success && res.title && res.content) {
        setUrlPreview({
          url: res.url ?? url,
          title: res.title,
          content: res.content,
          wordCount: res.wordCount || res.content.split(/\s+/).length
        })
        showToast({
          type: 'success',
          title: 'Content Extracted',
          message: `Successfully extracted "${res.title}". Click save to add to knowledge base.`
        })
      } else {
        const errorMsg = res.error || 'Failed to fetch webpage content'
        setError(errorMsg)
        showToast({
          type: 'error',
          title: 'Fetch Failed',
          message: errorMsg
        })
      }
    } catch (err: any) {
      const errorMsg = err.message || 'An unexpected error occurred while fetching'
      setError(errorMsg)
      showToast({
        type: 'error',
        title: 'Fetch Error',
        message: errorMsg
      })
    } finally {
      setIsFetchingUrl(false)
    }
  }

  const handleSaveUrlDoc = async () => {
    if (!urlPreview) return
    setError(null)
    setIsSaving(true)
    try {
      const saved = await saveKnowledgeDocument({
        accountId,
        title: urlPreview.title,
        sourceType: 'url',
        sourceUrl: urlPreview.url,
        content: urlPreview.content
      })
      if (!saved.success) throw new Error(saved.error)
      showToast({
        type: 'success',
        title: 'Document Saved',
        message: `"${urlPreview.title}" saved to knowledge base.`
      })
      clearSavedSuggestion({ url: urlPreview.url })
      setInputUrl('')
      setUrlPreview(null)
    } catch (err: any) {
      setError(err.message || 'Failed to save document')
      showToast({
        type: 'error',
        title: 'Save Failed',
        message: err.message || 'Failed to save document'
      })
    } finally {
      setIsSaving(false)
    }
  }

  const handleSaveArtifact = async () => {
    if (!artifactTitle.trim() || !artifactContent.trim()) {
      setError('Please provide both a title and artifact content.')
      showToast({
        type: 'error',
        title: 'Missing Fields',
        message: 'Please provide both a title and artifact content.'
      })
      return
    }
    setError(null)
    setIsSaving(true)
    try {
      const saved = await saveKnowledgeDocument({
        accountId,
        title: artifactTitle,
        sourceType: 'artifact',
        content: artifactContent
      })
      if (!saved.success) throw new Error(saved.error)
      showToast({
        type: 'success',
        title: 'Artifact Saved',
        message: `"${artifactTitle.trim()}" saved to knowledge base.`
      })
      clearSavedSuggestion({ title: artifactTitle })
      setArtifactTitle('')
      setArtifactContent('')
    } catch (err: any) {
      setError(err.message || 'Failed to save artifact')
      showToast({
        type: 'error',
        title: 'Save Failed',
        message: err.message || 'Failed to save artifact'
      })
    } finally {
      setIsSaving(false)
    }
  }

  const handleFetchWritingExamples = async () => {
    if (!writingExampleUrl.trim()) {
      setError('Enter a public AI conversation link to fetch.')
      return
    }
    setError(null)
    setIsFetchingWritingExamples(true)
    setWritingExamplePreview(null)
    try {
      const res = await fetchWritingExamplePreview(writingExampleUrl.trim())
      if (!res.success || !res.title || !res.content) {
        throw new Error(
          res.error || 'Could not read this conversation. You can paste the text instead.'
        )
      }
      setWritingExamplePreview({
        url: res.url ?? writingExampleUrl.trim(),
        title: res.title,
        content: res.content,
        wordCount: res.wordCount || res.content.split(/\s+/).filter(Boolean).length
      })
    } catch (err: any) {
      setError(err.message || 'Could not fetch this public conversation.')
    } finally {
      setIsFetchingWritingExamples(false)
    }
  }

  const handleSaveWritingExamples = async () => {
    const preview = writingExampleMode === 'link' ? writingExamplePreview : null
    const title = (preview?.title ?? pastedExampleTitle).trim()
    const content = preview?.content ?? pastedExampleContent
    if (!title || !content.trim()) {
      setError('Add a title and the writing you want us to learn from.')
      return
    }
    const examples = splitWritingExamples(content)
    if (examples.length === 0) {
      setError('Keep at least one example with 21 or more characters.')
      return
    }
    if (examples.length > 4) {
      setError('Save up to four examples at a time. Remove extra conversation turns or combine them.')
      return
    }
    if (examples.some(example => example.length > 12_000)) {
      setError('Each writing example must be 12,000 characters or less.')
      return
    }
    if (examples.reduce((sum, example) => sum + example.length, 0) > 40_000) {
      setError('Keep the examples under 40,000 characters in total.')
      return
    }

    setError(null)
    setIsSaving(true)
    try {
      const saved = await saveWritingExamples({
        accountId,
        sourceUrl: preview?.url ?? null,
        sourceTitle: title,
        examples
      })
      if (!saved.success) throw new Error(saved.error)
      showToast({
        type: 'success',
        title: 'Writing Examples Saved',
        message: 'Future posts and blogs can now use these examples for style.'
      })
      setWritingExampleUrl('')
      setWritingExamplePreview(null)
      setPastedExampleTitle('')
      setPastedExampleContent('')
    } catch (err: any) {
      setError(err.message || 'Failed to save writing examples.')
      showToast({
        type: 'error',
        title: 'Save Failed',
        message: err.message || 'Failed to save writing examples.'
      })
    } finally {
      setIsSaving(false)
    }
  }

  // Confirmed by the ConfirmPopover around the delete button.
  const handleDelete = async (docId: string) => {
    setDeletingId(docId)
    try {
      const deleted = await deleteKnowledgeDocument(docId, accountId)
      if (!deleted.success) throw new Error(deleted.error)
      showToast({
        type: 'info',
        title: 'Document Removed',
        message: 'Document removed from knowledge base.'
      })
    } catch (err: any) {
      setError(err.message || 'Failed to delete document')
      showToast({
        type: 'error',
        title: 'Delete Failed',
        message: err.message || 'Failed to delete document'
      })
    } finally {
      setDeletingId(null)
    }
  }

  const handleDeleteWritingExampleImport = async (importId: string) => {
    setDeletingId(importId)
    try {
      const deleted = await deleteWritingExampleImport(importId, accountId)
      if (!deleted.success) throw new Error(deleted.error)
      showToast({
        type: 'info',
        title: 'Writing Examples Removed',
        message: 'The saved copy was removed. The original share link is unchanged.'
      })
    } catch (err: any) {
      setError(err.message || 'Failed to remove writing examples.')
      showToast({
        type: 'error',
        title: 'Delete Failed',
        message: err.message || 'Failed to remove writing examples.'
      })
    } finally {
      setDeletingId(null)
    }
  }

  // A saved knowledge base is read-only until the header's Edit; Cancel clears
  // whatever was typed. Suggestions from the AI setup keep the step open.
  const editing = useStepView({
    dirty: hasPendingAiKnowledge,
    onCancel: () => {
      setInputUrl('')
      setUrlPreview(null)
      setArtifactTitle('')
      setArtifactContent('')
      setWritingExampleUrl('')
      setWritingExamplePreview(null)
      setPastedExampleTitle('')
      setPastedExampleContent('')
      setError(null)
    }
  })

  return (
    <div className="space-y-8">
      {error && (
        <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-4 text-sm text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}

      {hasAiKnowledge && aiKnowledge && (
        <section className="border-accent/30 bg-accent/5 space-y-4 rounded-xl border p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              <Sparkles className="text-accent mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <h2 className="text-foreground text-sm font-semibold">
                  Suggested for you
                </h2>
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                updateDraftSuggestions(accountId, s => ({
                  ...s,
                  knowledge: EMPTY_SUGGESTIONS.knowledge
                }))
              }
              className="text-muted hover:text-foreground inline-flex items-center gap-1 text-xs"
            >
              <X className="h-3.5 w-3.5" />
              Dismiss
            </button>
          </div>

          {aiKnowledge.sources.length > 0 && (
            <ul className="space-y-2">
              {aiKnowledge.sources.map(source => {
                const already =
                  source.url && savedUrls.has(normalizeUrlForCompare(source.url))
                return (
                  <li
                    key={`${source.title}-${source.url}`}
                    className="border-border bg-surface flex flex-col gap-2 rounded-lg border p-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <p className="text-foreground font-medium">{source.title}</p>
                      <p className="text-muted">
                        {source.official && 'Your official site · '}
                        {source.url} · {source.reason}
                      </p>
                    </div>
                    {source.url && (
                      <button
                        type="button"
                        disabled={Boolean(already)}
                        onClick={() => {
                          setTab('url')
                          setInputUrl(source.url!)
                          setUrlPreview(null)
                        }}
                        className="border-border text-foreground hover:bg-surface-hover h-7 shrink-0 rounded-lg border px-2.5 font-medium disabled:opacity-50"
                      >
                        {already ? 'Already added' : 'Use this URL'}
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          {aiKnowledge.facts.length > 0 && (
            <div ref={factListRef} className="scroll-mt-4 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <p className="text-foreground text-xs font-semibold">Facts found</p>
                <button
                  type="button"
                  onClick={handleSaveFacts}
                  disabled={isSaving}
                  className="text-accent shrink-0 text-xs font-medium hover:underline disabled:opacity-50"
                >
                  {isSaving ? 'Saving…' : 'Save facts'}
                </button>
              </div>
              {pageFacts.map(fact => (
                <div key={fact.quote} className="bg-surface rounded-lg p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-foreground font-medium">{fact.statement}</span>
                    <ProvenanceBadge
                      kind="fact"
                      source={fact.source}
                      official={fact.official}
                    />
                  </div>
                  <p className="text-muted mt-1 italic">&ldquo;{fact.quote}&rdquo;</p>
                </div>
              ))}
              <Pagination
                {...factPageInfo}
                noun="facts"
                onPageChange={setFactPage}
                scrollTarget={factListRef}
              />
            </div>
          )}

          {aiKnowledge.suggestedAdditions.length > 0 && (
            <div className="space-y-2">
              <p className="text-foreground text-xs font-semibold">
                Worth adding
              </p>
              <ul className="space-y-1.5">
                {aiKnowledge.suggestedAdditions.map(addition => (
                  <li
                    key={addition}
                    className="flex items-center justify-between gap-3 text-xs"
                  >
                    <span className="text-muted">{addition}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setTab('artifact')
                        setArtifactTitle(addition.split(':')[0]!.slice(0, 120))
                      }}
                      className="text-accent shrink-0 font-medium hover:underline"
                    >
                      Add
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      <section
        className={`border-border bg-surface space-y-5 rounded-xl border p-6 ${
          editing ? '' : 'hidden'
        }`}
      >
        <div>
          <h2 className="text-foreground text-base font-semibold">
            Import past AI writing
          </h2>
          <p className="text-muted mt-1 max-w-3xl text-sm leading-relaxed">
            Fetch a public ChatGPT, Claude or other AI conversation link, then review the text.
            Keep only outputs you want future writing to resemble; remove prompts and unrelated turns.
            The newest four saved examples guide style, not factual claims.
          </p>
          <p className="text-muted mt-2 text-xs leading-relaxed">
            We save a copy here. Revoking the original share link will not remove that copy; delete this import below when you want it removed.
          </p>
        </div>

        <div className="bg-surface-hover border-border flex w-fit items-center gap-1 rounded-lg border p-1">
          <button
            type="button"
            onClick={() => setWritingExampleMode('link')}
            className={`h-7 rounded-md px-3 text-xs font-semibold transition-colors ${
              writingExampleMode === 'link'
                ? 'bg-surface text-foreground shadow-sm'
                : 'text-muted hover:text-foreground'
            }`}
          >
            Public link
          </button>
          <button
            type="button"
            onClick={() => setWritingExampleMode('paste')}
            className={`h-7 rounded-md px-3 text-xs font-semibold transition-colors ${
              writingExampleMode === 'paste'
                ? 'bg-surface text-foreground shadow-sm'
                : 'text-muted hover:text-foreground'
            }`}
          >
            Paste conversation
          </button>
        </div>

        {writingExampleMode === 'link' ? (
          <div className="space-y-4">
            <div className="flex gap-3">
              <TextField
                inputMode="url"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                value={writingExampleUrl}
                onChange={event => setWritingExampleUrl(event.target.value)}
                placeholder="https://chatgpt.com/share/... or https://claude.ai/share/..."
                className="flex-1 px-3.5"
              />
              <button
                type="button"
                onClick={handleFetchWritingExamples}
                disabled={isFetchingWritingExamples || !writingExampleUrl.trim()}
                className="bg-accent hover:bg-accent-hover text-background flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium shadow-sm transition-colors disabled:opacity-50"
              >
                {isFetchingWritingExamples ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Fetching…
                  </>
                ) : (
                  'Fetch'
                )}
              </button>
            </div>

            {writingExamplePreview && (
              <div className="border-border bg-surface-hover space-y-4 rounded-xl border p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400">
                    {writingExamplePreview.wordCount} words fetched
                  </span>
                  <a
                    href={writingExamplePreview.url ?? undefined}
                    target="_blank"
                    rel="noreferrer"
                    className="text-muted inline-flex max-w-xs items-center gap-1 truncate text-xs hover:text-accent"
                  >
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                    {writingExamplePreview.url}
                  </a>
                </div>
                <div>
                  <label className="text-foreground mb-1 block text-xs font-medium">
                    Title
                  </label>
                  <TextField
                    value={writingExamplePreview.title}
                    onChange={event =>
                      setWritingExamplePreview({
                        ...writingExamplePreview,
                        title: event.target.value
                      })
                    }
                    className="bg-surface py-1.5"
                  />
                </div>
                <div>
                  <label className="text-foreground mb-1 block text-xs font-medium">
                    Conversation text
                  </label>
                  <TextArea
                    rows={10}
                    value={writingExamplePreview.content}
                    onChange={event =>
                      setWritingExamplePreview({
                        ...writingExamplePreview,
                        content: event.target.value
                      })
                    }
                    className="bg-surface p-3 font-mono text-xs"
                  />
                  <p className="text-muted mt-1.5 text-xs">
                    For several approved outputs, put a line containing --- between them. Up to four are saved.
                  </p>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleSaveWritingExamples}
                    disabled={isSaving}
                    className="bg-accent hover:bg-accent-hover text-background flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium transition-colors disabled:opacity-50"
                  >
                    {isSaving ? 'Saving…' : 'Save writing examples'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <label className="text-foreground mb-1.5 block text-xs font-medium">
                Title
              </label>
              <TextField
                value={pastedExampleTitle}
                onChange={event => setPastedExampleTitle(event.target.value)}
                placeholder="e.g. ChatGPT examples for LinkedIn posts"
                className="px-3.5"
              />
            </div>
            <div>
              <label className="text-foreground mb-1.5 block text-xs font-medium">
                Conversation text or approved outputs
              </label>
              <TextArea
                rows={10}
                value={pastedExampleContent}
                onChange={event => setPastedExampleContent(event.target.value)}
                placeholder="Remove prompts and unrelated turns. Separate up to four approved outputs with a line containing ---"
                className="p-3.5 font-mono text-xs"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleSaveWritingExamples}
                disabled={isSaving || !pastedExampleTitle.trim() || !pastedExampleContent.trim()}
                className="bg-accent hover:bg-accent-hover text-background flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium shadow-sm transition-colors disabled:opacity-50"
              >
                {isSaving ? 'Saving…' : 'Save writing examples'}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Ingestion Panel */}
      <section
        className={`border-border bg-surface space-y-6 rounded-xl border p-6 ${
          editing ? '' : 'hidden'
        }`}
      >
        <div className="bg-surface-hover border-border flex w-fit items-center gap-1 rounded-lg border p-1">
          <button
            type="button"
            onClick={() => setTab('url')}
            className={`flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors ${
              tab === 'url'
                ? 'bg-surface text-foreground shadow-sm'
                : 'text-muted hover:text-foreground'
            }`}
          >
            <Globe className="text-accent h-3.5 w-3.5" />
            Add a link
          </button>
          <button
            type="button"
            onClick={() => setTab('artifact')}
            className={`flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors ${
              tab === 'artifact'
                ? 'bg-surface text-foreground shadow-sm'
                : 'text-muted hover:text-foreground'
            }`}
          >
            <FileText className="text-accent h-3.5 w-3.5" />
            Paste text
          </button>
        </div>

        {tab === 'url' && (
          <div className="space-y-4">
            <div className="flex gap-3">
              <TextField
                inputMode="url"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                value={inputUrl}
                onChange={e => setInputUrl(e.target.value)}
                placeholder="https://example.com/article"
                className="flex-1 px-3.5"
              />
              <button
                type="button"
                onClick={handleFetchUrl}
                disabled={isFetchingUrl || !inputUrl.trim()}
                className="bg-accent hover:bg-accent-hover text-background flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium shadow-sm transition-colors disabled:opacity-50"
              >
                {isFetchingUrl ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Fetching…
                  </>
                ) : (
                  'Fetch'
                )}
              </button>
            </div>

            {/* Extracted Preview */}
            {urlPreview && (
              <div className="border-border bg-surface-hover space-y-4 rounded-xl border p-5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {urlPreview.wordCount} words
                  </span>
                  <span className="text-muted max-w-xs truncate text-xs">
                    {urlPreview.url}
                  </span>
                </div>

                <div>
                  <label className="text-foreground mb-1 block text-xs font-medium">
                    Title
                  </label>
                  <TextField
                    value={urlPreview.title}
                    onChange={e =>
                      setUrlPreview({ ...urlPreview, title: e.target.value })
                    }
                    className="bg-surface py-1.5"
                  />
                </div>

                <div>
                  <label className="text-foreground mb-1 block text-xs font-medium">
                    Text
                  </label>
                  <TextArea
                    rows={6}
                    value={urlPreview.content}
                    onChange={e =>
                      setUrlPreview({ ...urlPreview, content: e.target.value })
                    }
                    className="bg-surface p-3 font-mono text-xs"
                  />
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleSaveUrlDoc}
                    disabled={isSaving}
                    className="bg-accent hover:bg-accent-hover text-background flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium transition-colors disabled:opacity-50"
                  >
                    {isSaving ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Saving…
                      </>
                    ) : (
                      'Save'
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'artifact' && (
          <div className="space-y-4">
            <div>
              <label className="text-foreground mb-1.5 block text-xs font-medium">
                Title
              </label>
              <TextField
                value={artifactTitle}
                onChange={e => setArtifactTitle(e.target.value)}
                placeholder="e.g. Customer case study"
                className="px-3.5"
              />
            </div>

            <div>
              <label className="text-foreground mb-1.5 block text-xs font-medium">
                Text
              </label>
              <TextArea
                rows={6}
                value={artifactContent}
                onChange={e => setArtifactContent(e.target.value)}
                placeholder="Paste a case study, transcript, release note or talk"
                className="p-3.5"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleSaveArtifact}
                disabled={
                  isSaving || !artifactTitle.trim() || !artifactContent.trim()
                }
                className="bg-accent hover:bg-accent-hover text-background flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium shadow-sm transition-colors disabled:opacity-50"
              >
                {isSaving ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Saving…
                  </>
                ) : (
                  'Save'
                )}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="scroll-mt-4 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-foreground flex items-center gap-2 text-base font-semibold">
            <Sparkles className="text-accent h-4 w-4" />
            Writing examples ({initialWritingExampleImports.reduce((sum, item) => sum + item.examples.length, 0)})
          </h2>
        </div>
        {initialWritingExampleImports.length === 0 ? (
          <div className="border-border bg-surface rounded-xl border border-dashed py-8 text-center">
            <p className="text-foreground text-sm font-medium">No writing examples yet</p>
            <p className="text-muted mt-1 text-xs">
              Add a reviewed AI output above to help future writing match your style.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {initialWritingExampleImports.map(item => (
              <article
                key={item.id}
                className="border-border bg-surface space-y-3 rounded-xl border p-5"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-semibold uppercase text-violet-600 dark:bg-violet-950/40 dark:text-violet-400">
                        {item.sourceProvider}
                      </span>
                      <h3 className="text-foreground truncate text-sm font-semibold">
                        {item.sourceTitle}
                      </h3>
                      <span className="text-muted text-xs">
                        {item.examples.length} {item.examples.length === 1 ? 'example' : 'examples'}
                      </span>
                      {!item.isActive && (
                        <span className="bg-surface-hover text-muted rounded-full px-2 py-0.5 text-[11px] font-medium">
                          Not used after identity change
                        </span>
                      )}
                      {item.sourceUrl && (
                        <a
                          href={item.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-muted hover:text-accent"
                          title="Open original share link"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                    <p className="text-muted text-xs">
                      {item.isActive ? 'Style reference only' : 'Archived style reference'} · saved copy from {(item.updatedAt instanceof Date ? item.updatedAt : new Date(item.updatedAt)).toLocaleDateString()}
                    </p>
                  </div>
                  <ConfirmPopover
                    title="Delete these writing examples?"
                    description="The saved copy is removed from future generation. The original public link is unchanged."
                    confirmLabel="Delete"
                    onConfirm={() => handleDeleteWritingExampleImport(item.id)}
                    disabled={deletingId === item.id}
                  >
                    <button
                      type="button"
                      disabled={deletingId === item.id}
                      className={`text-muted p-1 transition-colors hover:text-rose-500 ${
                        editing ? '' : 'hidden'
                      }`}
                      title="Delete writing examples"
                    >
                      {deletingId === item.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                    </button>
                  </ConfirmPopover>
                </div>
                <div className="space-y-2">
                  {item.examples.map((example, index) => (
                    <p
                      key={`${item.id}-${index}`}
                      className="bg-surface-hover text-muted line-clamp-3 rounded-lg p-3 text-xs leading-relaxed"
                    >
                      <span className="text-foreground font-semibold">Example {index + 1}: </span>
                      {example}
                    </p>
                  ))}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Ingested Documents List */}
      <section ref={docListRef} className="scroll-mt-4 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-foreground flex items-center gap-2 text-base font-semibold">
            <BookOpen className="text-accent h-4 w-4" />
            Documents ({initialDocs.length})
          </h2>
        </div>

        {initialDocs.length === 0 ? (
          <div className="border-border bg-surface rounded-xl border border-dashed py-12 text-center">
            <p className="text-foreground text-sm font-medium">
              No documents yet
            </p>
            <p className="text-muted mt-1 text-xs">
              Add a link or paste text above.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {pageDocs.map(doc => {
              // Summary and claims live in their own columns; rows written before
              // that still carry the packed JSON blob in `summary`.
              let summaryText = doc.summary || undefined
              let claims = doc.keyClaims || []
              if (summaryText?.trim().startsWith('{')) {
                try {
                  const packed = JSON.parse(summaryText)
                  summaryText = packed.summaryText || packed.summary || undefined
                  if (claims.length === 0 && Array.isArray(packed.claims)) {
                    claims = packed.claims
                  }
                } catch {
                  // Leave the raw value alone if it will not parse.
                }
              }
              const parsedSummary = { summaryText }
              const isExpanded = expandedDocId === doc.id

              return (
                <div
                  key={doc.id}
                  className="border-border bg-surface hover:border-accent/30 space-y-3 rounded-xl border p-5 transition-colors"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase ${
                            doc.sourceType === 'url'
                              ? 'bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-400'
                              : 'dark:bg-purple-950/40 bg-purple-50 text-purple-600 dark:text-purple-400'
                          }`}
                        >
                          {doc.sourceType}
                        </span>
                        {doc.oldNews && (
                          <span className="bg-surface-hover text-muted rounded-full px-2 py-0.5 text-[11px] font-medium">
                            Over 6 months old · not used for ideas
                          </span>
                        )}
                        <h3 className="text-foreground truncate text-sm font-semibold">
                          {doc.title}
                        </h3>
                        {doc.sourceUrl && (
                          <a
                            href={doc.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-muted hover:text-accent"
                            title="Visit Source"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>

                      {parsedSummary.summaryText && (
                        <p className="text-muted line-clamp-2 text-xs leading-relaxed">
                          {parsedSummary.summaryText}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedDocId(isExpanded ? null : doc.id)
                        }
                        className="text-accent flex items-center gap-1 text-xs font-medium hover:underline"
                      >
                        <Layers className="h-3.5 w-3.5" />
                        {claims.length} Claims
                        {isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>

                      <ConfirmPopover
                        title="Delete this document?"
                        description="It is removed from the knowledge base, along with its extracted claims."
                        confirmLabel="Delete"
                        onConfirm={() => handleDelete(doc.id)}
                        disabled={deletingId === doc.id}
                      >
                        <button
                          type="button"
                          disabled={deletingId === doc.id}
                          className={`text-muted p-1 transition-colors hover:text-rose-500 ${
                            editing ? '' : 'hidden'
                          }`}
                          title="Delete document"
                        >
                          {deletingId === doc.id ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Trash2 className="h-4 w-4" />
                          )}
                        </button>
                      </ConfirmPopover>
                    </div>
                  </div>

                  {/* Expandable Verified Claims */}
                  {isExpanded && (
                    <div className="border-border space-y-3 border-t pt-3">
                      <p className="text-foreground text-xs font-semibold tracking-wider uppercase">
                        Extracted Key Claims &amp; Quotes ({claims.length})
                      </p>
                      {claims.length === 0 ? (
                        <p className="text-muted text-xs">
                          No claims extracted for this item.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {paginate(claims, claimPage, PAGE_SIZE).rows.map((c, cIdx) => (
                            <div
                              key={`${claimPage}-${cIdx}`}
                              className="bg-surface-hover border-border space-y-1.5 rounded-lg border p-3"
                            >
                              <p className="text-foreground text-xs font-medium">
                                • {c.claim}
                              </p>
                              <div className="text-muted bg-surface flex items-start gap-1.5 rounded p-2 text-[11px] italic">
                                <Quote className="text-accent mt-0.5 h-3 w-3 shrink-0" />
                                <span>&quot;{c.quote}&quot;</span>
                              </div>
                            </div>
                          ))}
                          <Pagination
                            {...paginate(claims, claimPage, PAGE_SIZE).pageInfo}
                            noun="claims"
                            onPageChange={setClaimPage}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
            <Pagination
              {...docPageInfo}
              noun="documents"
              onPageChange={setDocPage}
              scrollTarget={docListRef}
            />
          </div>
        )}
      </section>
    </div>
  )
}
