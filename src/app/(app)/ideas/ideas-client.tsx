'use client'

import {
  Fragment,
  useEffect,
  useOptimistic,
  startTransition,
  useRef,
  useState,
  useTransition
} from 'react'
import { markDataChanged } from '@/components/refresh-on-back'
import { adjustIdeasToReview } from '@/lib/ideas-badge'
import { usePathname, useRouter } from 'next/navigation'
import Link from 'next/link'
import { Sparkles, ArrowRight, Check, CheckCheck, Link2, Play, Square, SquareCheck, SquareMinus, Trash2, Wand2, X } from 'lucide-react'
import { buttonClassName } from '@/components/button'
import { IdeaCardData } from '@/components/idea-card'
import { CreatePostsDialog } from '@/components/create-posts-dialog'
import { SimilarPostDialog } from '@/components/similar-post-dialog'
import {
  cleanFormats,
  FORMATS,
  formatsForIdeaPosts,
  isPlatformId,
  PLATFORMS,
  type FormatId,
  type PlatformId
} from '@/lib/formats'
import {
  SIMILAR_POST_ENABLED,
  type ReferencePost,
  type SharedPostRef
} from '@/lib/reference-post/types'
import { GenerateRunDialog, type RunPickerData } from '@/components/generate-run-dialog'
import { PlatformTabs } from '@/components/platform-tabs'
import { IDEA_STATUS_LABEL, isSelectableIdea, RunIdeaCard } from '@/components/run-idea-card'
import { PageHeader } from '@/components/page-header'
import { AiDraftingStatus, type DraftingStatus } from '@/components/ai-drafting-status'
import {
  approveIdea,
  rejectIdea,
  editIdea,
  draftSelectedIdeas,
  approveAllIdeas,
  deleteIdeas,
  stopDraftingIdeas
} from './actions'
import { createSimilarPostAction } from './reference-actions'
import { showToast } from '@/components/toast-notification'
import { ConfirmPopover } from '@/components/confirm-popover'
import { StatusFilterMenu } from '@/components/status-filter-menu'
import { Pagination } from '@/components/pagination'
import { cn } from '@/lib/cn'
import { formatAbsoluteDateTime } from '@/lib/format-date'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import type { IdentitySummary } from '@/lib/identity'
import type { PageInfo } from '@/lib/pagination'
import { STATUS_TABS, type StatusFilter } from './status-filter'
import { useDraftingPoll } from './use-drafting-poll'
import {
  currentDrafting,
  followDrafting,
  forgetDrafting,
  summarizeDrafting,
  trackGenerationPage
} from './background-generation'
import { GeneratingIdeasBanner, type ActiveRun } from './generating-ideas-banner'

type ClientIdeaData = IdeaCardData & {
  accountId: string
  /** The skills picked when the idea was made (SkillChoice). */
  skillIds?: unknown
  /** The goals whose skills its posts are written with, whatever is picked. */
  skillGoalIds?: string[]
  runId?: string | null
  runCreatedAt?: Date | string | null
  /** The platforms ticked for its run; null when none were. */
  runChannels?: string[] | null
  /** The identity's name when the run started. */
  runAccountName?: string | null
  /** The goals the run was started for. */
  runGoalTitles?: string[] | null
  /** The public post it was made from ("From a link"). */
  reference?: SharedPostRef | null
  /** The formats it has posts in, for a drafted idea. */
  postFormats?: string[]
}

const statusLabel = (status: StatusFilter) =>
  status === 'all' ? 'All statuses' : IDEA_STATUS_LABEL[status]

const EMPTY_STATE: Record<StatusFilter, { title: string; body: string }> = {
  proposed: {
    title: 'Nothing waiting for review',
    body: 'Start a run to generate new grounded ideas.'
  },
  approved: {
    title: 'No approved ideas',
    body: 'Approve ideas from To review, then select them to draft posts.'
  },
  drafted: {
    title: 'No drafted ideas',
    body: 'Ideas turned into posts show up here.'
  },
  rejected: { title: 'No rejected ideas', body: 'Ideas you reject show up here.' },
  all: { title: 'No ideas yet', body: 'Start a run to generate grounded ideas.' }
}

export function IdeasClient({
  initialIdeas,
  pageInfo,
  status,
  statusCounts,
  proposedIds,
  approvedIds,
  draftingIds = [],
  activeRuns = [],
  identity,
  platform = null,
  platformOptions = [],
  platformCounts,
  enabledFormats,
  picker,
  openSimilar = false,
  openGenerate = false
}: {
  /** One page of the ideas the status filter shows; pageInfo says which. */
  initialIdeas: ClientIdeaData[]
  pageInfo: PageInfo
  status: StatusFilter
  statusCounts: Record<StatusFilter, number>
  /** Every idea waiting for review, on any page. */
  proposedIds: string[]
  /** Every approved idea not yet drafted, on any page. */
  approvedIds: string[]
  /** Every idea being drafted now, on any page or platform. */
  draftingIds?: string[]
  /** The identity's runs still generating ideas. */
  activeRuns?: ActiveRun[]
  identity: IdentitySummary
  /** The one platform whose ideas are shown; null for every platform. */
  platform?: PlatformId | null
  /** The platforms with a tab: those posted on, or with ideas. */
  platformOptions?: PlatformId[]
  /** How many ideas each platform tab holds under the status filter. */
  platformCounts?: { all: number; byPlatform: Partial<Record<PlatformId, number>> }
  /** The formats the identity writes: all Create posts offers. */
  enabledFormats: FormatId[]
  /** For Generate ideas: the goals and platforms a run can be for. */
  picker?: RunPickerData
  /** Opens "Create a post like one you saw" (?similar=1, from the Posts page). */
  openSimilar?: boolean
  /** Opens Generate ideas (?generate=1, from the Dashboard). */
  openGenerate?: boolean
}) {
  const router = useRouter()
  const pathname = usePathname()
  // Creating posts asks first which platforms and types of post to write
  // (CreatePostsDialog); the last answer is kept for Try again.
  const [createDialog, setCreateDialog] = useState<
    | { kind: 'selected' }
    | { kind: 'approve' }
    | { kind: 'single'; id: string }
    // A post like a shared one: its platforms, once the post has been read.
    | { kind: 'similar'; reference: ReferencePost }
    | null
  >(null)
  // "From a link": reading the shared post comes first (SimilarPostDialog).
  // Switched off for now (SIMILAR_POST_ENABLED): ?similar=1 opens nothing.
  const [similarOpen, setSimilarOpen] = useState(SIMILAR_POST_ENABLED && openSimilar)
  // The latest post like a shared one, kept for Try again.
  const [similarJob, setSimilarJob] = useState<{
    reference: ReferencePost
    formats: FormatId[]
    imageFormats: FormatId[]
    carouselFormats: FormatId[]
    skillIds: string[] | null
  } | null>(null)
  // Opened from another page (?similar=1 from Posts, ?generate=1 from the
  // Dashboard): the address drops the flag, so a reload or Back does not
  // open the dialog again.
  useEffect(() => {
    if (!openSimilar && !openGenerate) return
    const params = new URLSearchParams(window.location.search)
    if (!params.has('similar') && !params.has('generate')) return
    params.delete('similar')
    params.delete('generate')
    const query = params.toString()
    window.history.replaceState(null, '', query ? `?${query}` : window.location.pathname)
  }, [openSimilar, openGenerate])
  const [lastFormats, setLastFormats] = useState<FormatId[] | undefined>()
  // The formats ticked "Add an image" in Create posts, sent with the formats
  // (runDrafting) and kept for Try again, as lastFormats is.
  const imageFormatsRef = useRef<FormatId[] | undefined>(undefined)
  // Of those, the ones set to "Carousel"; the rest get a single image.
  const carouselFormatsRef = useRef<FormatId[] | undefined>(undefined)
  // The skills ticked in Create posts, kept for Try again too.
  const skillIdsRef = useRef<string[] | null | undefined>(undefined)
  const [ideas, setIdeas] = useState<ClientIdeaData[]>(initialIdeas)
  // The server sends a new page after every action here (each revalidates
  // /ideas) and on each page or filter change. It replaces the local copy,
  // which only holds the optimistic changes made until it arrives. Adjusted
  // during render, as on the Posts page, so the old list never paints.
  const [shownIdeas, setShownIdeas] = useState(initialIdeas)
  if (initialIdeas !== shownIdeas) {
    setShownIdeas(initialIdeas)
    setIdeas(initialIdeas)
  }
  // A page past the end, such as the last page once its ideas have all moved
  // out of the filter, is served as the last page. The URL follows, so a
  // reload, Back and the page numbers all agree on where the list is.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const shown = pageInfo.page > 1 ? String(pageInfo.page) : null
    if (params.get('page') === shown) return
    if (shown) params.set('page', shown)
    else params.delete('page')
    const query = params.toString()
    window.history.replaceState(null, '', query ? `?${query}` : pathname)
  }, [pageInfo.page, pathname])

  // The filter is loaded on the server, so the menu shows the new choice
  // while that page loads.
  const [isFiltering, startFiltering] = useTransition()
  const [selectedStatus, setSelectedStatus] = useOptimistic(status)
  const [selectedPlatform, setSelectedPlatform] = useOptimistic(platform)
  // Status and platform both live in the URL. Defaults ('all', every
  // platform) are left out, and a new filter starts on its first page.
  const filterQuery = (next: { status: StatusFilter; platform: PlatformId | null }) => {
    const query: Record<string, string> = {}
    if (next.status !== 'all') query.status = next.status
    if (next.platform) query.platform = next.platform
    return query
  }
  const pushFilters = (next: { status: StatusFilter; platform: PlatformId | null }) => {
    const query = new URLSearchParams(filterQuery(next)).toString()
    router.push(query ? `${pathname}?${query}` : pathname)
  }
  const changeStatus = (next: StatusFilter) =>
    startFiltering(() => {
      setSelectedStatus(next)
      pushFilters({ status: next, platform })
    })
  const changePlatform = (next: PlatformId | null) =>
    startFiltering(() => {
      setSelectedPlatform(next)
      // A selection made on one platform's ideas does not carry over.
      clearSelection()
      pushFilters({ status, platform: next })
    })
  const platformLabel = platform ? PLATFORMS[platform].label : null
  // Generate ideas opens the run picker, starting on the platform shown.
  const [generateOpen, setGenerateOpen] = useState(openGenerate)
  const [isActionBusy, setIsActionBusy] = useState(false)
  const draftingRef = useRef(false)
  const [ideaActionBusyId, setIdeaActionBusyId] = useState<string | null>(null)
  // Drafting keeps going when the reviewer leaves the page. Coming back, a
  // batch started here (still followed in the background) picks up where it
  // was: progress, Stop, and the posts opened once it is done. Ideas left
  // drafting otherwise (from a run's page, or before a reload) show as under
  // way too, and the list comes back once they are done.
  const [resumed] = useState(() => {
    const batch = currentDrafting(identity.id)
    return { batch, ids: [...new Set([...(batch?.ids ?? []), ...draftingIds])] }
  })
  const [draftStatus, setDraftStatus] = useState<DraftingStatus>(
    resumed.ids.length > 0 ? 'processing' : 'idle'
  )
  const [draftError, setDraftError] = useState<string | null>(null)
  // The ideas behind the latest drafting attempt, so Try again retries exactly those.
  const [draftTargetIds, setDraftTargetIds] = useState<string[]>(resumed.ids)
  // Ideas being drafted in the background, followed until they are done.
  const [pollIds, setPollIds] = useState<string[]>(resumed.ids)
  const [openPostsWhenDone, setOpenPostsWhenDone] = useState(resumed.batch !== null)
  const [isStopping, setIsStopping] = useState(false)
  // How many posts each idea had when it was queued, to count the new ones.
  const [postsBefore, setPostsBefore] = useState<Record<string, number>>(
    resumed.batch?.postsBefore ?? {}
  )
  // This page follows the drafting and the runs itself while it is open.
  useEffect(() => trackGenerationPage(), [])
  const isDrafting = draftStatus === 'processing'
  // While posts are being generated (and until we navigate to them), only the
  // progress panel is shown — the ideas list would just be noise.
  const showGeneratingOnly = draftStatus === 'processing' || draftStatus === 'success'

  // The ideas ticked for posts. Kept across pages and filters; only ideas
  // still to review or approved count, so one drafted or rejected since
  // drops out on its own. A drafted idea ticked for more platforms counts
  // too: it is remembered with the formats it has posts in, so the dialog
  // can say which platforms it is drafted for whatever page it was on.
  const [ticked, setTicked] = useState<string[]>([])
  const [draftedTicks, setDraftedTicks] = useState<Record<string, string[]>>({})
  const isDraftedTick = (id: string) => Object.hasOwn(draftedTicks, id)
  // Rejected ideas ticked, for Delete only: Create posts leaves them out.
  const [rejectedTicks, setRejectedTicks] = useState<string[]>([])
  const selection = ticked.filter(
    (id) =>
      proposedIds.includes(id) ||
      approvedIds.includes(id) ||
      isDraftedTick(id) ||
      rejectedTicks.includes(id)
  )
  const selectedApproved = selection.filter((id) => approvedIds.includes(id))
  const selectedProposed = selection.filter((id) => proposedIds.includes(id))
  const selectedDrafted = selection.filter(isDraftedTick)
  // What Create posts drafts: the approved ideas and the drafted ones.
  const selectedToDraft = [...selectedApproved, ...selectedDrafted]
  const tickMany = (ids: string[], on: boolean) => {
    setTicked((prev) =>
      on ? [...new Set([...prev, ...ids])] : prev.filter((x) => !ids.includes(x))
    )
    setDraftedTicks((prev) => {
      const next = { ...prev }
      for (const id of ids) {
        const idea = ideas.find((i) => i.id === id)
        if (on && idea?.status === 'drafted') next[id] = idea.postFormats ?? []
        else delete next[id]
      }
      return next
    })
    const rejected = ids.filter(
      (id) => ideas.find((i) => i.id === id)?.status === 'rejected'
    )
    setRejectedTicks((prev) =>
      on ? [...new Set([...prev, ...rejected])] : prev.filter((x) => !ids.includes(x))
    )
  }
  const setTick = (id: string, on: boolean) => tickMany([id], on)
  const clearSelection = () => {
    setTicked([])
    setDraftedTicks({})
    setRejectedTicks([])
  }
  // The formats each idea already has posts in, for the dialog.
  const postFormatsOf = (id: string): string[] =>
    draftedTicks[id] ??
    (ideas.find((i) => i.id === id && i.status === 'drafted')?.postFormats ?? [])

  // All ideas here already belong to the active account (scoped server-side)
  // and match the filter; this hides ones an action has just moved out of it
  // until the server's next page arrives.
  const filteredIdeas = ideas.filter(
    (idea) => status === 'all' || idea.status === status
  )

  // The ideas on this page that can be ticked, for "Select all" / "Select page":
  // drafted and rejected ones only on their own tabs, so selecting a mixed
  // list never adds posts to ideas that have theirs without that being the point.
  const selectableShown = filteredIdeas
    .filter(
      (i) =>
        isSelectableIdea(i.status) ||
        (status === 'drafted' && i.status === 'drafted') ||
        (status === 'rejected' && i.status === 'rejected')
    )
    .map((i) => i.id)
  const selectedShownCount = selectableShown.filter((id) => selection.includes(id)).length
  const allShownTicked =
    selectableShown.length > 0 && selectedShownCount === selectableShown.length
  const hasMultiplePages = pageInfo.pageCount > 1
  const selectAllLabel = hasMultiplePages
    ? `Select page (${selectableShown.length})`
    : `Select all (${selectableShown.length})`
  const selectionCheckboxLabel =
    selectedShownCount === 0
      ? selectAllLabel
      : selection.length === selectedShownCount
        ? `${selectedShownCount} selected`
        : `${selectedShownCount} on page`

  // Ideas come in batches, one per run. Once the list holds more than one, or
  // a batch made under another name, each batch gets a heading.
  const showRunHeaders =
    new Set(filteredIdeas.map(groupOf)).size > 1 ||
    filteredIdeas.some(
      i => i.runAccountName && i.runAccountName !== identity.name
    )

  const approvedCount = approvedIds.length
  const allProposedIds = proposedIds

  // The tabs, counts and selections come from the server, so the page is
  // refreshed after decisions, in the background: once none is still being
  // saved, so a refresh never overwrites one in flight, and once for a burst.
  const decisionsInFlight = useRef(0)
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current)
  }, [])
  const refreshAfterDecisions = () => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current)
    refreshTimer.current = setTimeout(() => {
      if (decisionsInFlight.current === 0) startTransition(() => router.refresh())
    }, 600)
  }

  // The decision shows at once and is put back if the server refuses it.
  const decideIdea = async (id: string, status: 'approved' | 'rejected') => {
    const previous = ideas.find((i) => i.id === id)?.status
    if (!previous) return
    const setStatus = (next: string) =>
      setIdeas((prev) => prev.map((i) => (i.id === id ? { ...i, status: next } : i)))
    setIdeaActionBusyId(id)
    setStatus(status)
    decisionsInFlight.current++
    try {
      const res = status === 'approved' ? await approveIdea(id) : await rejectIdea(id)
      if (!res.success) throw new Error(res.error)
      markDataChanged()
      // The sidebar badge counts ideas still to review.
      if (previous === 'proposed') adjustIdeasToReview(-1)
      showToast(
        status === 'approved'
          ? { title: 'Approved', message: 'Idea successfully approved', type: 'success' }
          : { title: 'Rejected', message: 'Idea rejected', type: 'info' }
      )
    } catch (err: any) {
      setStatus(previous)
      showToast({
        title: status === 'approved' ? 'Approve failed' : 'Reject failed',
        message: err?.message || 'Please try again.',
        type: 'error'
      })
    } finally {
      decisionsInFlight.current--
      setIdeaActionBusyId(null)
      refreshAfterDecisions()
    }
  }

  const handleApprove = (id: string) => decideIdea(id, 'approved')

  const handleApproveAll = async () => {
    if (allProposedIds.length === 0) return
    setIsActionBusy(true)
    try {
      const res = await approveAllIdeas(allProposedIds)
      if (res.success) {
        // Only what the server actually approved, which can be fewer than were
        // sent if some ideas were drafted elsewhere since this list loaded.
        const approvedIds = res.approvedIds ?? []
        setIdeas((prev) =>
          prev.map((i) => (approvedIds.includes(i.id) ? { ...i, status: 'approved' } : i))
        )
        const skippedCount = allProposedIds.length - approvedIds.length
        if (skippedCount > 0) {
          showToast({
            title: 'Some ideas not approved',
            message: `${approvedIds.length} approved, ${skippedCount} could not be approved. Refresh the page to see their current status.`,
            type: 'error'
          })
        } else {
          showToast({
            title: 'Approved All',
            message: `Approved ${approvedIds.length} idea${approvedIds.length === 1 ? '' : 's'}.`,
            type: 'success'
          })
        }
      } else {
        showToast({ title: 'Approve all failed', message: res.error, type: 'error' })
      }
    } finally {
      setIsActionBusy(false)
    }
  }

  const handleReject = (id: string) => decideIdea(id, 'rejected')

  // Deletes one idea or the selection. Posts made from them are kept.
  const handleDelete = async (ids: string[]) => {
    if (ids.length === 0) return
    setIsActionBusy(true)
    if (ids.length === 1) setIdeaActionBusyId(ids[0]!)
    try {
      const res = await deleteIdeas(ids)
      if (!res.success) {
        showToast({ title: 'Delete failed', message: res.error, type: 'error' })
        return
      }
      const gone = res.deletedIds
      setIdeas((prev) => prev.filter((i) => !gone.includes(i.id)))
      tickMany(gone, false)
      markDataChanged()
      const skipped = ids.length - gone.length
      showToast({
        title: 'Deleted',
        message: `Deleted ${gone.length} idea${gone.length === 1 ? '' : 's'}.${
          skipped > 0
            ? ` ${skipped} could not be deleted: ${skipped === 1 ? 'it is' : 'they are'} being drafted.`
            : ''
        }`,
        type: skipped > 0 ? 'info' : 'success'
      })
    } finally {
      setIdeaActionBusyId(null)
      setIsActionBusy(false)
    }
  }

  const handleEditSave = async (id: string, payload: { hookConcept: string; angle: string }) => {
    setIdeaActionBusyId(id)
    try {
      const res = await editIdea(id, {
        angle: payload.angle,
        hookConcept: payload.hookConcept
      })
      if (res.success) {
        setIdeas((prev) =>
          prev.map((i) =>
            i.id === id ? { ...i, angle: payload.angle, hookConcept: payload.hookConcept } : i
          )
        )
        showToast({ title: 'Saved', message: 'Idea edits saved successfully', type: 'success' })
      } else {
        showToast({ title: 'Save failed', message: res.error, type: 'error' })
      }
      return res.success
    } finally {
      setIdeaActionBusyId(null)
    }
  }

  // Approving and drafting are one operation at a time. Several clicks in the
  // same tick all run before the busy state renders and disables the button;
  // the ref turns the extras away straight away. Whoever takes it must be the
  // one to release it.
  const draftIdeas = async (targetIds: string[], formats?: FormatId[]) => {
    if (targetIds.length === 0 || draftingRef.current) return
    draftingRef.current = true
    try {
      await runDrafting(targetIds, formats)
    } finally {
      draftingRef.current = false
    }
  }

  // Queues the ideas for drafting. The caller holds draftingRef. The action
  // answers at once; the posts are written in the background and followed by
  // useDraftingPoll below.
  const runDrafting = async (targetIds: string[], formats?: FormatId[]) => {
    setIsActionBusy(true)
    setSimilarJob(null)
    setLastFormats(formats)
    setDraftStatus('processing')
    setDraftError(null)
    setDraftTargetIds(targetIds)
    // Where an idea goes back to when nothing is queued for it: drafted if it
    // has posts already, else approved (one still to review was approved
    // just before this).
    const wasDrafted = new Set(
      ideas.filter((i) => targetIds.includes(i.id) && i.status === 'drafted').map((i) => i.id)
    )
    const putBack = (ids: string[]) =>
      setIdeas((prev) =>
        prev.map((i) =>
          ids.includes(i.id)
            ? { ...i, status: wasDrafted.has(i.id) ? 'drafted' : 'approved' }
            : i
        )
      )
    setIdeas((prev) => prev.map((i) => (targetIds.includes(i.id) ? { ...i, status: 'drafting' } : i)))

    try {
      const res = await draftSelectedIdeas({
        ideaIds: targetIds,
        formats,
        imageFormats: formats ? imageFormatsRef.current : undefined,
        carouselFormats: formats ? carouselFormatsRef.current : undefined,
        skillIds: formats ? skillIdsRef.current : undefined
      })
      if (res.success) {
        tickMany(targetIds, false)
        if (res.note) {
          showToast({ title: 'Some ideas were skipped', message: res.note, type: 'info' })
        }
        const queued = res.queuedIds ?? []
        // The ones skipped are not being drafted: as they were.
        putBack(targetIds.filter((id) => !queued.includes(id)))
        setPostsBefore(res.postsBefore ?? {})
        setOpenPostsWhenDone(true)
        setPollIds(queued)
        // Followed in the background too, should the reviewer go elsewhere.
        followDrafting(identity.id, queued, res.postsBefore ?? {})
      } else {
        // Roll the optimistic update back: nothing is being drafted, so these
        // ideas are as they were (approved, or drafted with their posts).
        putBack(targetIds)
        setDraftStatus('error')
        setDraftError(res.error || 'Drafting failed. Please try again.')
        showToast({
          title: 'Drafting failed',
          message: res.error || 'Drafting failed. Please try again.',
          type: 'error'
        })
      }
    } catch (err: any) {
      putBack(targetIds)
      setDraftStatus('error')
      setDraftError(err?.message || 'Something went wrong while drafting posts.')
      showToast({
        title: 'Drafting failed',
        message: err?.message || 'Something went wrong while drafting posts.',
        type: 'error'
      })
    } finally {
      setIsActionBusy(false)
    }
  }

  useDraftingPoll(pollIds, {
    onStatuses: (rows) =>
      setIdeas((prev) =>
        prev.map((i) => {
          const row = rows.find((r) => r.id === i.id)
          return row ? { ...i, status: row.status } : i
        })
      ),
    onDone: (rows) => {
      setPollIds([])
      forgetDrafting(pollIds)
      const { made, postCount, notDrafted, reason } = summarizeDrafting(rows, postsBefore)
      if (!openPostsWhenDone) {
        // A batch started elsewhere: shown as under way here too, so the page
        // says it is done, and its lists and counts catch up.
        setDraftStatus('idle')
        if (made.length > 0) {
          showToast({
            title: 'Posts generated',
            message: `${postCount} post${postCount === 1 ? '' : 's'} drafted and ready for review in Posts.`,
            type: 'success'
          })
        }
        router.refresh()
        return
      }
      if (made.length === 0) {
        const message = `No post could be drafted. The ideas are as they were; try again.${
          reason ? ` Reason: ${reason}` : ''
        }`
        setDraftStatus('error')
        setDraftError(message)
        showToast({ title: 'Drafting failed', message, type: 'error' })
        router.refresh()
        return
      }
      setDraftStatus('success')
      showToast({
        title: 'Posts generated',
        message: `${postCount} post${postCount === 1 ? '' : 's'} drafted and ready for review.${
          notDrafted > 0
            ? ` ${notDrafted} idea${notDrafted === 1 ? '' : 's'} got no new post and ${notDrafted === 1 ? 'is' : 'are'} as before.`
            : ''
        }`,
        type: 'success'
      })
      router.push('/posts')
    }
  })

  // Stop generating (a click on Create posts by mistake, or a change of mind):
  // the ideas still being drafted go back to how they were, and a post still
  // being written is dropped on the server. Ideas that finished before keep
  // their posts.
  const stopGenerating = async () => {
    const ids = pollIds
    if (ids.length === 0 || isStopping) return
    setIsStopping(true)
    try {
      const res = await stopDraftingIdeas(ids)
      if (!res.success) {
        showToast({ title: 'Could not stop', message: res.error, type: 'error' })
        return
      }
      if (res.stopped === 0) {
        // Already done: the poll finishes it as usual.
        return
      }
      setPollIds([])
      forgetDrafting(ids)
      setOpenPostsWhenDone(false)
      setDraftStatus('idle')
      setDraftError(null)
      setIdeas((prev) =>
        prev.map((i) => {
          const row = res.ideas.find((r) => r.id === i.id)
          return row ? { ...i, status: row.status } : i
        })
      )
      const finished = res.ideas.filter(
        (r) => r.status === 'drafted' && (r.posts ?? 0) > (postsBefore[r.id] ?? 0)
      ).length
      showToast({
        title: 'Generation stopped',
        message:
          finished > 0
            ? `${finished} idea${finished === 1 ? '' : 's'} had already finished and kept ${finished === 1 ? 'its posts' : 'their posts'}; the rest are as they were.`
            : 'No posts were made. The ideas are as they were.',
        type: 'info'
      })
      router.refresh()
    } catch {
      showToast({ title: 'Could not stop', message: 'Generation could not be stopped. Please try again.', type: 'error' })
    } finally {
      setIsStopping(false)
    }
  }

  // Posts are made only from the selected ideas that are approved, or
  // drafted (for the platforms they have no post on).
  const handleDraftSelected = async (formats: FormatId[]) => {
    await draftIdeas(selectedToDraft, formats)
  }

  // A post like a shared one. The action reads the post and makes its idea
  // (a minute at most), then its post is written in the background and
  // followed like any other drafting.
  const startSimilar = async (job: NonNullable<typeof similarJob>) => {
    if (draftingRef.current) return
    draftingRef.current = true
    setSimilarJob(job)
    setIsActionBusy(true)
    setDraftStatus('processing')
    setDraftError(null)
    setDraftTargetIds([])
    try {
      const res = await createSimilarPostAction({
        reference: job.reference,
        formats: job.formats,
        imageFormats: job.imageFormats,
        carouselFormats: job.carouselFormats,
        skillIds: job.skillIds
      })
      if (res.success) {
        markDataChanged()
        setOpenPostsWhenDone(true)
        setPollIds([res.ideaId])
        followDrafting(identity.id, [res.ideaId], {})
      } else {
        setDraftStatus('error')
        setDraftError(res.error)
        showToast({ title: 'The post could not be started', message: res.error, type: 'error' })
      }
    } catch (err: any) {
      const message = err?.message || 'Something went wrong while starting the post.'
      setDraftStatus('error')
      setDraftError(message)
      showToast({ title: 'The post could not be started', message, type: 'error' })
    } finally {
      draftingRef.current = false
      setIsActionBusy(false)
    }
  }

  const handleApproveSelected = async () => {
    if (selectedProposed.length === 0) return
    setIsActionBusy(true)
    try {
      const res = await approveAllIdeas(selectedProposed)
      if (res.success) {
        const done = res.approvedIds ?? []
        setIdeas((prev) => prev.map((i) => (done.includes(i.id) ? { ...i, status: 'approved' } : i)))
        showToast({
          title: 'Approved',
          message: `Approved ${done.length} selected idea${done.length === 1 ? '' : 's'}.`,
          type: 'success'
        })
      } else {
        showToast({ title: 'Approve failed', message: res.error, type: 'error' })
      }
    } finally {
      setIsActionBusy(false)
    }
  }

  // One click: approve the selected ideas still waiting for review, then draft
  // posts for every selected idea that is now approved, and for the selected
  // drafted ones. Nothing outside the selection is approved or drafted.
  const handleApproveSelectedAndDraft = async (formats: FormatId[]) => {
    const alreadyApprovedIds = selectedToDraft
    const toApprove = selectedProposed
    if (toApprove.length === 0 || draftingRef.current) return
    draftingRef.current = true

    try {
      setIsActionBusy(true)
      setDraftStatus('processing')
      setDraftError(null)
      let approvedNow: string[] | null = null
      try {
        const res = await approveAllIdeas(toApprove)
        if (res.success) {
          approvedNow = res.approvedIds ?? []
          const done = approvedNow
          setIdeas((prev) =>
            prev.map((i) => (done.includes(i.id) ? { ...i, status: 'approved' } : i))
          )
        } else {
          showToast({ title: 'Approve all failed', message: res.error, type: 'error' })
        }
      } catch (err: any) {
        showToast({
          title: 'Approve all failed',
          message: err?.message || 'Something went wrong while approving ideas.',
          type: 'error'
        })
      }

      if (!approvedNow) {
        setIsActionBusy(false)
        setDraftStatus('idle')
        return
      }
      // Stays busy straight through into drafting, which clears it when done.
      await runDrafting([...alreadyApprovedIds, ...approvedNow], formats)
    } finally {
      draftingRef.current = false
    }
  }

  // An idea's own Create post asks for the platform and type first.
  const handleDraftSingle = async (id: string) => {
    setCreateDialog({ kind: 'single', id })
  }

  const draftSingle = async (id: string, formats: FormatId[]) => {
    setIdeaActionBusyId(id)
    try {
      await draftIdeas([id], formats)
    } finally {
      setIdeaActionBusyId(null)
    }
  }

  // The ideas the open dialog creates posts from, and what it says.
  const dialogTargetIds =
    createDialog?.kind === 'single'
      ? [createDialog.id]
      : createDialog?.kind === 'approve'
        ? selection
        : selectedToDraft
  const dialogPosts = `${dialogTargetIds.length} post${dialogTargetIds.length === 1 ? '' : 's'}`
  // The skills picked for those ideas (as their run was started), ticked at
  // first so drafting keeps them; none picked: the picker's own defaults.
  const dialogSkillIds = (() => {
    const choices = dialogTargetIds.map(
      id => ideas.find(idea => idea.id === id)?.skillIds
    )
    const picked = choices.flatMap(c => (Array.isArray(c) ? c : []))
    // Every idea's run was started with no skill ticked: none here either.
    const noneTicked = choices.length > 0 && choices.every(c => Array.isArray(c))
    return picked.length > 0 || noneTicked ? [...new Set(picked)] : null
  })()
  // Those turned on, and the platforms ticked for these ideas' runs.
  const dialogFormats = cleanFormats([
    ...enabledFormats,
    ...ideas
      .filter(idea => dialogTargetIds.includes(idea.id))
      .flatMap(idea => formatsForIdeaPosts(enabledFormats, idea))
  ])
  const dialogGoalIds = [
    ...new Set(
      dialogTargetIds.flatMap(id => ideas.find(idea => idea.id === id)?.skillGoalIds ?? [])
    )
  ]
  const confirmCreate = (
    formats: FormatId[],
    imageFormats: FormatId[],
    carouselFormats: FormatId[],
    skillIds: string[] | null
  ) => {
    const open = createDialog
    setCreateDialog(null)
    imageFormatsRef.current = imageFormats
    carouselFormatsRef.current = carouselFormats
    // Null (no skill could be offered) leaves each idea's own.
    skillIdsRef.current = skillIds ?? undefined
    // Not awaited: drafting shows its own progress.
    if (open?.kind === 'similar')
      void startSimilar({
        reference: open.reference,
        formats,
        imageFormats,
        carouselFormats,
        skillIds
      })
    else if (open?.kind === 'single') void draftSingle(open.id, formats)
    else if (open?.kind === 'approve') void handleApproveSelectedAndDraft(formats)
    else void handleDraftSelected(formats)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title="Idea Review & Approval"
        description={`Review ${platformLabel ? `${platformLabel} ` : ''}post ideas for ${identity.name}`}
        actions={
          isDrafting ? (
            <>
              <span
                aria-busy
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-semibold text-background opacity-75 shadow-sm"
              >
                <Sparkles className="h-3.5 w-3.5 animate-pulse" />
                Generating posts…
              </span>
              <button
                type="button"
                onClick={stopGenerating}
                // Enabled once the ideas are queued: before that there is nothing to stop.
                disabled={pollIds.length === 0 || isStopping}
                title="Stop generating these posts"
                className={buttonClassName({ variant: 'secondary', size: 'sm' })}
              >
                <Square className="h-3 w-3 fill-current" />
                {isStopping ? 'Stopping…' : 'Stop'}
              </button>
            </>
          ) : showGeneratingOnly ? null : selection.length > 0 ? (
            // With ideas ticked, every action works on the selection only.
            <>
              <span className="text-foreground inline-flex h-8 items-center gap-1 text-[13px] font-medium tabular-nums">
                {/* Phones show just the number so the row stays one line. */}
                <span>
                  {selection.length}
                  <span className="hidden sm:inline"> selected</span>
                </span>
                <button
                  type="button"
                  onClick={clearSelection}
                  aria-label={`Clear selection (${selection.length} selected)`}
                  className="text-muted hover:text-foreground hover:bg-surface-hover ml-1 inline-flex h-7 w-7 items-center justify-center rounded-lg"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>

              {selectedProposed.length > 0 && (
                <button
                  type="button"
                  onClick={handleApproveSelected}
                  disabled={isActionBusy}
                  className="inline-flex cursor-pointer h-8 items-center gap-1.5 rounded-lg border border-accent/30 px-3.5 text-[13px] font-semibold text-accent transition-colors hover:bg-accent/10 disabled:opacity-60"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span>Approve</span>
                </button>
              )}

              <ConfirmPopover
                title={`Delete ${selection.length} idea${selection.length === 1 ? '' : 's'}?`}
                description={
                  selectedDrafted.length > 0
                    ? "They are removed for good. Posts already made from them are kept."
                    : "They are removed for good. This can't be undone."
                }
                confirmLabel="Delete"
                tone="danger"
                align="end"
                onConfirm={() => handleDelete(selection)}
                disabled={isActionBusy}
              >
                <button
                  type="button"
                  disabled={isActionBusy}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-rose-500/30 px-3.5 text-[13px] font-semibold text-rose-600 transition-colors hover:bg-rose-500/10 disabled:opacity-60 dark:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              </ConfirmPopover>

              {selectedProposed.length === 0 && selectedToDraft.length === 0 ? null : selectedProposed.length === 0 ? (
                <button
                  type="button"
                  onClick={() => setCreateDialog({ kind: 'selected' })}
                  disabled={isActionBusy}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-semibold text-background shadow-sm transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{`Create ${selectedToDraft.length} post${selectedToDraft.length === 1 ? '' : 's'}`}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              ) : (
                // The dialog says what is approved first and asks for the platforms.
                <button
                  type="button"
                  onClick={() => setCreateDialog({ kind: 'approve' })}
                  disabled={isActionBusy}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-semibold text-background shadow-sm transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Approve &amp; Create Posts</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </>
          ) : (
            <>
              {SIMILAR_POST_ENABLED && (
                <button
                  type="button"
                  onClick={() => setSimilarOpen(true)}
                  aria-label="Create a post like one you saw, from its link"
                  title="Create a post like a public post, reel or video, from its link"
                  className="border-border bg-surface text-foreground hover:bg-surface-hover inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium transition-colors sm:px-3.5"
                >
                  <Link2 className="text-accent h-3.5 w-3.5" />
                  {/* Icon only on phones, so the header's buttons stay on one row. */}
                  <span className="hidden sm:inline">From a link</span>
                </button>
              )}
              {/* Every run that made ideas: its research, steps and cost. */}
              <Link
                href="/runs"
                title="Every run: its research, the ideas it made and what it cost"
                className="border-border bg-surface text-foreground hover:bg-surface-hover inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium transition-colors sm:px-3.5"
              >
                <Play className="text-accent h-3.5 w-3.5" />
                {/* Icon only on phones, so the header's buttons stay on one row. */}
                <span className="sr-only sm:not-sr-only">Run Details</span>
              </Link>
              {picker && (
                <button
                  type="button"
                  onClick={() => setGenerateOpen(true)}
                  data-tour="generate-ideas"
                  aria-label={platformLabel ? `Generate ${platformLabel} ideas` : 'Generate ideas'}
                  className="border-border bg-surface text-foreground hover:bg-surface-hover inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium transition-colors sm:px-3.5"
                >
                  <Wand2 className="text-accent h-3.5 w-3.5" />
                  {/* Icon only on phones, so the header's buttons stay on one row. */}
                  <span className="hidden sm:inline">
                    {platformLabel ? `Generate ${platformLabel} ideas` : 'Generate ideas'}
                  </span>
                </button>
              )}
              {allProposedIds.length > 0 && (
                <ConfirmPopover
                  title={`Approve all ${allProposedIds.length} ${platformLabel ? `${platformLabel} ` : ''}ideas?`}
                  description={
                    platformLabel
                      ? `Every ${platformLabel} idea waiting for review moves to Approved; other platforms' ideas are left alone. No posts are written until you select ideas and create them.`
                      : 'Every idea waiting for review moves to Approved. No posts are written until you select ideas and create them.'
                  }
                  confirmLabel="Approve all"
                  tone="neutral"
                  onConfirm={handleApproveAll}
                  disabled={isActionBusy}
                >
                  <button
                    type="button"
                    disabled={isActionBusy}
                    className="inline-flex cursor-pointer h-8 items-center gap-1.5 rounded-lg border border-accent/30 px-3.5 text-[13px] font-semibold text-accent transition-colors hover:bg-accent/10 disabled:opacity-60"
                  >
                    <CheckCheck className="h-3.5 w-3.5" />
                    <span>Approve all ({allProposedIds.length})</span>
                  </button>
                </ConfirmPopover>
              )}

              {approvedCount > 0 && (
                // Picks the approved ideas; posts are created from the selection.
                <button
                  type="button"
                  onClick={() => {
                    clearSelection()
                    tickMany(approvedIds, true)
                  }}
                  disabled={isActionBusy}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-semibold text-background shadow-sm transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <SquareCheck className="h-3.5 w-3.5" />
                  <span>Select {approvedCount} approved</span>
                </button>
              )}
            </>
          )
        }
        bottomContent={
          showGeneratingOnly ? undefined : (
            <div className="space-y-2.5">
              {platformOptions.length > 1 && (
                <PlatformTabs
                  label="Show ideas for one platform"
                  options={platformOptions}
                  value={selectedPlatform}
                  onChange={changePlatform}
                  counts={platformCounts}
                />
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-0.5 pb-0.5">
                <StatusFilterMenu
                  value={selectedStatus}
                  options={STATUS_TABS}
                  label={statusLabel}
                  counts={statusCounts}
                  onChange={changeStatus}
                />
                {selectableShown.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={allShownTicked}
                    aria-label={
                      allShownTicked
                        ? hasMultiplePages
                          ? `Clear ${selectedShownCount} selected on this page`
                          : `Clear ${selectedShownCount} selected`
                        : selectAllLabel
                    }
                    title={allShownTicked ? 'Click to clear selection' : selectAllLabel}
                    onClick={() => tickMany(selectableShown, !allShownTicked)}
                    className={buttonClassName({
                      variant: 'secondary',
                      size: 'sm',
                      className: cn(
                        'shrink-0 px-2.5 text-xs whitespace-nowrap tabular-nums',
                        selectedShownCount > 0 &&
                          'border-accent/40 bg-accent/10 text-accent hover:bg-accent/15'
                      )
                    })}
                  >
                    {allShownTicked ? (
                      <SquareCheck aria-hidden className="h-3.5 w-3.5" />
                    ) : selectedShownCount > 0 ? (
                      <SquareMinus aria-hidden className="h-3.5 w-3.5" />
                    ) : (
                      <Square aria-hidden className="text-muted h-3.5 w-3.5" />
                    )}
                    <span>{selectionCheckboxLabel}</span>
                  </button>
                )}
                {selection.length > 0 && selection.length !== selectedShownCount && (
                  <span className="bg-accent/10 text-accent inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap tabular-nums">
                    {selection.length} selected
                  </span>
                )}
                <p className="text-muted hidden text-xs md:block">
                  Posts are written only from selected ideas that are approved.
                </p>
              </div>
            </div>
          )
        }
      />

      {/* Scrollable ideas list */}
      <div className="clear-help-button relative flex-1 overflow-y-auto p-4 sm:px-6 sm:pb-5">
        <div className="w-full space-y-4">
          <GeneratingIdeasBanner runs={activeRuns} />
          <AiDraftingStatus
            status={draftStatus}
            subject={
              similarJob
                ? 'the post you shared'
                : draftTargetIds.length > 0
                  ? `${draftTargetIds.length} approved idea${draftTargetIds.length === 1 ? '' : 's'}`
                  : 'your ideas'
            }
            errorMessage={draftError}
            onRetry={() =>
              void (similarJob ? startSimilar(similarJob) : draftIdeas(draftTargetIds, lastFormats))
            }
            retryDisabled={isActionBusy}
          />

          {showGeneratingOnly ? null : filteredIdeas.length === 0 ? (
            <div
              className={cn(
                'rounded-2xl border-2 border-dashed border-border bg-surface p-12 text-center transition-opacity',
                isFiltering && 'opacity-60'
              )}
            >
              <Sparkles className="mx-auto mb-3 h-8 w-8 text-muted" />
              <h3 className="text-sm font-semibold text-foreground">
                {platformLabel
                  ? `${EMPTY_STATE[status].title} for ${platformLabel}`
                  : EMPTY_STATE[status].title}
              </h3>
              <p className="mx-auto mt-1 mb-5 max-w-sm text-xs leading-relaxed text-muted">
                {platformLabel && (status === 'all' || status === 'proposed')
                  ? `Generate ideas made for ${platformLabel} and what works there, or look at every platform's ideas.`
                  : EMPTY_STATE[status].body}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {picker && (
                  <button
                    type="button"
                    onClick={() => setGenerateOpen(true)}
                    data-tour="generate-ideas"
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-semibold text-background transition-colors hover:bg-accent-hover"
                  >
                    <Wand2 className="h-3.5 w-3.5" />
                    {platformLabel ? `Generate ${platformLabel} ideas` : 'Generate ideas'}
                  </button>
                )}
                {SIMILAR_POST_ENABLED && (
                  <button
                    type="button"
                    onClick={() => setSimilarOpen(true)}
                    className="border-border bg-surface text-foreground hover:bg-surface-hover inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-medium transition-colors"
                  >
                    <Link2 className="text-accent h-3.5 w-3.5" />
                    From a link
                  </button>
                )}
                {platform ? (
                  <button
                    type="button"
                    onClick={() => changePlatform(null)}
                    className="border-border bg-surface text-foreground hover:bg-surface-hover inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-medium transition-colors"
                  >
                    All platforms
                  </button>
                ) : (
                  <Link
                    href="/runs"
                    className="border-border bg-surface text-foreground hover:bg-surface-hover inline-flex h-8 items-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-medium transition-colors"
                  >
                    View Runs
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                )}
              </div>
            </div>
          ) : (
            <div
              aria-busy={isFiltering}
              className={cn(
                'grid grid-cols-1 items-start gap-4 lg:grid-cols-2 transition-opacity',
                isFiltering && 'opacity-60'
              )}
            >
              {filteredIdeas.map((idea, index) => (
                <Fragment key={idea.id}>
                  {showRunHeaders &&
                    (index === 0 || groupOf(idea) !== groupOf(filteredIdeas[index - 1]!)) && (
                      <RunGroupHeader
                        idea={idea}
                        currentName={identity.name}
                      />
                    )}
                  <RunIdeaCard
                    idea={idea}
                    onApprove={handleApprove}
                    onReject={handleReject}
                    onEditSave={handleEditSave}
                    onDraft={handleDraftSingle}
                    isBusy={ideaActionBusyId === idea.id}
                    showStatus={status === 'all'}
                    selected={selection.includes(idea.id)}
                    onSelectChange={setTick}
                    canAddPosts
                    onDelete={(id) => handleDelete([id])}
                  />
                </Fragment>
              ))}
            </div>
          )}

          {!showGeneratingOnly && (
            <div className="pb-8">
              <Pagination
                {...pageInfo}
                noun="ideas"
                variant="footer"
                query={filterQuery({ status, platform })}
              />
            </div>
          )}
        </div>
      </div>

      {picker && (
        <GenerateRunDialog
          open={generateOpen}
          onClose={() => setGenerateOpen(false)}
          picker={picker}
          initialChannel={platform}
        />
      )}

      {SIMILAR_POST_ENABLED && similarOpen && (
        <SimilarPostDialog
          onCancel={() => setSimilarOpen(false)}
          onNext={(reference) => {
            setSimilarOpen(false)
            setCreateDialog({ kind: 'similar', reference })
          }}
        />
      )}

      {createDialog?.kind === 'similar' && (
        <CreatePostsDialog
          title="Create a post like this one"
          description="Choose where your post goes and what type of post to write. It is written in your voice and saved for review, like any post."
          suggested={similarSuggested(createDialog.reference, enabledFormats)}
          enabledFormats={enabledFormats}
          initialPlatforms={
            isPlatformId(createDialog.reference.source) &&
            enabledFormats.some((f) => FORMATS[f].platform === createDialog.reference.source)
              ? [createDialog.reference.source]
              : platform
                ? [platform]
                : undefined
          }
          imageByDefault={similarWantsImage(createDialog.reference)}
          confirmLabel="Create post"
          onCancel={() => setCreateDialog(null)}
          onConfirm={confirmCreate}
        />
      )}

      {createDialog && createDialog.kind !== 'similar' && (
        <CreatePostsDialog
          title={
            createDialog.kind === 'approve'
              ? `Approve and create ${dialogPosts}`
              : `Create ${dialogPosts}`
          }
          initialSkillIds={dialogSkillIds}
          goalIds={dialogGoalIds}
          description={
            createDialog.kind === 'approve'
              ? `The ${selectedProposed.length} selected idea${selectedProposed.length === 1 ? ' still to review is' : 's still to review are'} approved first. Choose where the posts go and what type of post to write. Ideas you did not select are left alone.`
              : `Choose where the post${dialogTargetIds.length === 1 ? '' : 's'} go and what type of post to write.${
                  dialogTargetIds.some((id) => postFormatsOf(id).length > 0)
                    ? ' Platforms an idea already has a post on are marked drafted; it gets posts on the others.'
                    : ''
                }`
          }
          suggested={ideas
            .filter((i) => dialogTargetIds.includes(i.id))
            .flatMap((i) => i.formatFit ?? [])}
          drafted={dialogTargetIds.map(postFormatsOf)}
          enabledFormats={dialogFormats}
          initialPlatforms={platform ? [platform] : undefined}
          confirmLabel={
            createDialog.kind === 'approve' ? 'Approve & create' : 'Create posts'
          }
          onCancel={() => setCreateDialog(null)}
          onConfirm={confirmCreate}
        />
      )}
    </div>
  )
}

/** Heading above the ideas of one run: when it ran, as whom, and for which goal. */
function RunGroupHeader({
  idea,
  currentName
}: {
  idea: ClientIdeaData
  currentName: string
}) {
  const mounted = useHasMounted()
  const ranAs = idea.runAccountName
  const renamed = Boolean(ranAs && ranAs !== currentName)

  return (
    <div className="border-border col-span-full mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-b pb-2 first:mt-0">
      <span className="text-foreground text-xs font-semibold">
        {idea.runCreatedAt
          ? mounted
            ? `Run of ${formatAbsoluteDateTime(idea.runCreatedAt)}`
            : 'Run'
          : idea.reference
            ? 'From links'
            : 'Earlier ideas'}
      </span>
      {ranAs && (
        <span
          title={
            renamed
              ? `This run was made when the identity was named ${ranAs}. It is named ${currentName} now.`
              : undefined
          }
          className={cn(
            'rounded-full px-2 py-0.5 text-[11px] font-semibold',
            renamed
              ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
              : 'bg-surface-hover text-muted'
          )}
        >
          {renamed ? `Made as ${ranAs}` : ranAs}
        </span>
      )}
      {idea.runGoalTitles && idea.runGoalTitles.length > 0 && (
        <span
          title={idea.runGoalTitles.join(', ')}
          className="text-muted min-w-0 truncate text-[11px]"
        >
          {idea.runGoalTitles.length === 1 ? 'Goal' : 'Goals'}:{' '}
          {idea.runGoalTitles.join(', ')}
        </span>
      )}
    </div>
  )
}

/** The formats on the shared post's own platform, marked as suggested for a post like it. */
function similarSuggested(reference: ReferencePost, enabled: FormatId[]): FormatId[] {
  return enabled.filter((f) => FORMATS[f].platform === reference.source)
}

/**
 * Whether a post like the shared one starts with "Add an image" ticked: not
 * when the shared post is text alone (an X or Threads post read in full with
 * no picture); every other kind has a picture, a cover or may have one.
 */
function similarWantsImage(reference: ReferencePost): boolean {
  return !(reference.kind === 'post' && (reference.source === 'x' || reference.source === 'threads'))
}

/** The heading an idea is listed under: its run, "From links", or "Earlier ideas". */
function groupOf(idea: { runId?: string | null; reference?: unknown }): string {
  return idea.runId ?? (idea.reference ? 'links' : 'earlier')
}
