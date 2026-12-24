'use client'

import {
  updateDraftSuggestions,
  useIdentitySetupDraft
} from '@/components/ai-setup/draft-store'
import { PrefillBanner } from '@/components/ai-setup/prefill-banner'
import { useSectionPrefill } from '@/components/ai-setup/use-section-prefill'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Menu } from '@/app/(app)/blogs/[id]/menu'
import {
  GenerateRunDialog,
  type RunPickerData
} from '@/components/generate-run-dialog'
import { Pagination } from '@/components/pagination'
import { showToast } from '@/components/toast-notification'
import { triggerNewRun } from '@/app/(app)/runs/actions'
import { FIELD_CLASS, Select, TextArea, TextField } from '@/components/ui/field'
import type { GoalSuggestion } from '@/lib/ai/skills/goal-suggestions/schema'
import { EMPTY_SUGGESTIONS } from '@/lib/ai/skills/profile-setup/schema'
import {
  goalCtasOf,
  MAX_GOAL_CTAS,
  singleGoalCta,
  type GoalCta
} from '@/lib/goal-ctas'
import { hasGoalTitle } from '@/lib/goal-titles'
import {
  GOAL_OBJECTIVES,
  OBJECTIVE_LABELS,
  objectivesFor
} from '@/lib/goal-objectives'
import { goalSuggestionValues, type GoalValues } from '@/lib/settings-merge'
import { PlatformMark } from '@/components/platform-mark'
import { useAiSkillOn } from '@/components/ai-skills-context'
import { SkillPicker, useSkillLibrary } from '@/components/skills/skill-picker'
import { SKILL_CONTENT_TYPES } from '@/lib/skill-library'
import { DEFAULT_PLATFORM_ID } from '@/lib/platforms'
import {
  cleanGoalPlatforms,
  DEFAULT_STYLES,
  goalPlatformsLabel,
  mixOf,
  PLATFORM_IDS,
  PLATFORMS,
  type ContentStyle,
  type PlatformId
} from '@/lib/formats'
import { cn } from '@/lib/cn'
import { PAGE_SIZE, paginate } from '@/lib/pagination'
import {
  ArrowRight,
  Check,
  CheckSquare,
  Compass,
  Edit2,
  Link as LinkIcon,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Play,
  Plus,
  Sparkles,
  Square,
  SquareMinus,
  Target,
  Trash2,
  Wand2,
  X,
  Zap
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import {
  createGoal,
  createGoals,
  deleteGoal,
  deleteGoals,
  resumeGoal,
  suggestGoalsAction,
  updateGoal,
  type GoalPayload
} from './actions'

type RawGoal = {
  id: string
  title: string
  objective: string
  keyMessage: string | null
  /** What readers are asked to do, each with its link. */
  ctas: GoalCta[] | null
  linkStrategy: string
  /** The platforms its posts go on; empty is every platform. */
  platforms?: string[]
  /** Skills every piece for it uses, on top of the always-on ones. */
  skillIds?: string[]
  isActive: boolean
  createdAt: Date | string
}

/** A call to action row in the goal form; `key` keeps rows apart while editing. */
type CtaRow = { key: number; action: string; url: string }

let nextCtaKey = 0
const ctaRow = (cta?: { action?: string | null; url?: string | null }): CtaRow => ({
  key: nextCtaKey++,
  action: cta?.action ?? '',
  url: cta?.url ?? ''
})
/** The rows for a goal's calls to action; a goal without any shows one blank row. */
const ctaRows = (ctas: GoalCta[]): CtaRow[] =>
  ctas.length > 0 ? ctas.map(ctaRow) : [ctaRow()]

/** Every objective with its label, for showing a saved goal's. */
const OBJECTIVES = GOAL_OBJECTIVES.map(value => ({
  value,
  label: OBJECTIVE_LABELS[value]
}))

export function GoalsClient({
  accountId,
  platforms = [],
  platformStyles = {},
  initialGoals,
  usage,
  picker
}: {
  accountId: string
  /** The platforms the identity posts on, which a goal can be limited to. */
  platforms?: PlatformId[]
  /**
   * How the identity sounds on each platform: a goal for casual or fun
   * platforms is offered objectives about followers, fun and promotion.
   */
  platformStyles?: Partial<Record<PlatformId, ContentStyle>>
  initialGoals: RawGoal[]
  /** Ideas and posts made for each goal so far, by goal id. */
  usage: Record<string, { ideas: number; posts: number }>
  picker: RunPickerData
}) {
  const router = useRouter()
  const [showNewGoal, setShowNewGoal] = useState(initialGoals.length === 0)
  // The goals the run picker opens with ticked; null while it is closed.
  const [generateFor, setGenerateFor] = useState<string[] | null>(null)
  // Multi-selected goal IDs directly on the list page
  const [selectedGoalIds, setSelectedGoalIds] = useState<string[]>([])
  // Goal currently generating ideas directly without modal
  const [generatingGoalId, setGeneratingGoalId] = useState<string | null>(null)
  // The step scrolls inside the setup frame's card, not the window. The form
  // sits at the top of the step.
  const topRef = useRef<HTMLDivElement>(null)
  const scrollToForm = () =>
    topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  // Form states
  const [title, setTitle] = useState('')
  // The platforms the goal's posts go on; empty is every platform.
  const [goalPlatforms, setGoalPlatforms] = useState<PlatformId[]>([])
  // Skills picked for the goal, on top of the always-on ones.
  const [goalSkillIds, setGoalSkillIds] = useState<string[]>([])
  const skillLibrary = useSkillLibrary()
  // The objectives offered follow the styles of the goal's platforms; the
  // first is the default.
  const objectiveChoices = objectivesFor(
    mixOf(
      (goalPlatforms.length > 0 ? goalPlatforms : platforms).map(
        p => platformStyles[p] ?? DEFAULT_STYLES[p]
      )
    )
  )
  const defaultObjective = objectiveChoices[0]!
  const [objectiveType, setObjectiveType] =
    useState<GoalPayload['objectiveType']>(defaultObjective)
  const [keyMessage, setKeyMessage] = useState('')
  // What readers are asked to do; a post asks for one of them.
  const [ctas, setCtas] = useState<CtaRow[]>(() => [ctaRow()])
  const hasCtaLink = ctas.some(cta => cta.url.trim())
  const updateCta = (key: number, change: Partial<Omit<CtaRow, 'key'>>) =>
    setCtas(prev =>
      prev.map(cta => (cta.key === key ? { ...cta, ...change } : cta))
    )
  const removeCta = (key: number) =>
    setCtas(prev => {
      const left = prev.filter(cta => cta.key !== key)
      return left.length > 0 ? left : [ctaRow()]
    })
  const [linkStrategy, setLinkStrategy] =
    useState<GoalPayload['linkStrategy']>('first_comment')

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [actionId, setActionId] = useState<string | null>(null)
  // The goal whose Delete was picked from its menu, waiting on the confirm.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  // Delete for every selected goal: asked first, then pending while it runs.
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false)
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null)
  // The goal being edited is already on screen in the form; listing it again
  // below would show it twice. Update and Cancel clear this, restoring the list.
  const isEditing = editingGoalId !== null
  const [suggestions, setSuggestions] = useState<GoalSuggestion[] | null>(null)
  const [isSuggesting, setIsSuggesting] = useState(false)
  // The Suggested Goals panel: open to pick skills before suggesting.
  const [suggestOpen, setSuggestOpen] = useState(false)
  // How Suggest Goals was picked: skills first, or straight to suggestions
  // with only the always-on skills (no picker shown).
  const [suggestMode, setSuggestMode] = useState<'skills' | 'direct'>('skills')
  // Skills turned off in Settings → Configurations: no skill choices here.
  const skillsOn = useAiSkillOn('custom_skills')
  // The skills the suggestions follow; null until the picker has read them.
  const [suggestSkillIds, setSuggestSkillIds] = useState<string[] | null>(null)
  // Suggested goals ticked to save together, by title
  const [pickedSuggestions, setPickedSuggestions] = useState<string[]>([])
  const [savingSuggestions, setSavingSuggestions] = useState(false)

  const savedTitles = initialGoals.map(g => g.title)
  // Takes the AI goal off the draft, so it is not offered again.
  const dropSuggestedGoal = () =>
    updateDraftSuggestions(accountId, s => ({
      ...s,
      goals: EMPTY_SUGGESTIONS.goals
    }))

  // An AI setup goal opens the New Goal form prefilled; saving creates a new
  // goal, so existing goals are never touched.
  const prefill = useSectionPrefill<GoalValues>({
    draftKey: accountId,
    section: 'goals',
    getCurrent: () => ({
      title,
      objectiveType,
      keyMessage,
      // The AI suggests one call to action: the form's first.
      desiredAction: ctas[0]?.action ?? '',
      targetUrl: ctas[0]?.url ?? '',
      linkStrategy,
      platforms: goalPlatforms
    }),
    setValues: next => {
      setEditingGoalId(null)
      setShowNewGoal(true)
      if (next.title !== undefined) setTitle(next.title)
      if (next.objectiveType !== undefined) setObjectiveType(next.objectiveType)
      if (next.keyMessage !== undefined) setKeyMessage(next.keyMessage)
      const { desiredAction, targetUrl } = next
      if (desiredAction !== undefined || targetUrl !== undefined) {
        setCtas(prev => {
          const [first = ctaRow(), ...rest] = prev
          return [
            {
              ...first,
              ...(desiredAction !== undefined && { action: desiredAction }),
              ...(targetUrl !== undefined && { url: targetUrl })
            },
            ...rest
          ]
        })
      }
      if (next.linkStrategy !== undefined) setLinkStrategy(next.linkStrategy)
      if (next.platforms !== undefined) {
        setGoalPlatforms(cleanGoalPlatforms(next.platforms))
      }
    },
    // A suggested goal that is already saved is not offered again.
    suggestionValues: s => {
      const values = goalSuggestionValues(s.goals)
      return hasGoalTitle(savedTitles, values.title ?? '') ? {} : values
    },
    // An untouched form's preset choices are just defaults.
    isBlank: key =>
      (key === 'objectiveType' || key === 'linkStrategy') && !title.trim()
  })

  // The AI goal is already saved (here, or on another visit): take it off the
  // draft so it is not offered, and cannot be saved a second time.
  const suggestedGoalTitle =
    useIdentitySetupDraft(accountId)?.suggestions.goals.title?.value
  const suggestedGoalIsSaved = hasGoalTitle(
    savedTitles,
    typeof suggestedGoalTitle === 'string' ? suggestedGoalTitle : ''
  )
  useEffect(() => {
    if (suggestedGoalIsSaved) dropSuggestedGoal()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dropSuggestedGoal only reads accountId
  }, [accountId, suggestedGoalIsSaved])

  const resetForm = () => {
    setTitle('')
    setGoalPlatforms([])
    setGoalSkillIds([])
    setObjectiveType(defaultObjective)
    setKeyMessage('')
    setCtas([ctaRow()])
    setLinkStrategy('first_comment')
    setEditingGoalId(null)
  }

  // Direct suggestions pass null: the always-on skills only.
  const handleSuggest = async (
    skillIds = suggestMode === 'direct' ? null : suggestSkillIds
  ) => {
    setIsSuggesting(true)
    setError(null)
    try {
      const result = await suggestGoalsAction(accountId, skillIds)
      if (result.success) {
        setSuggestions(result.suggestions)
        setPickedSuggestions([])
      } else {
        showToast({
          type: 'error',
          title: 'No Suggestions',
          message: result.error
        })
      }
    } finally {
      setIsSuggesting(false)
    }
  }

  const toggleSuggestion = (title: string) =>
    setPickedSuggestions(prev =>
      prev.includes(title) ? prev.filter(t => t !== title) : [...prev, title]
    )

  // Saves every ticked suggestion as an active goal, in one request.
  const handleSaveSuggestions = async () => {
    if (!suggestions) return
    const picked = suggestions.filter(s => pickedSuggestions.includes(s.title))
    if (picked.length === 0) return
    setSavingSuggestions(true)
    setError(null)
    try {
      const saved = await createGoals(
        accountId,
        picked.map(s => ({
          title: s.title,
          objectiveType: s.objectiveType,
          keyMessage: s.keyMessage,
          ctas: singleGoalCta(s.desiredAction, s.targetUrl),
          linkStrategy: 'first_comment',
          platforms: s.platforms ?? []
        }))
      )
      if (!saved.success) throw new Error(saved.error)
      showToast({
        type: 'success',
        title: picked.length === 1 ? 'Goal Saved' : 'Goals Saved',
        message:
          picked.length === 1
            ? `Goal "${picked[0]!.title}" created successfully.`
            : `${picked.length} goals created successfully.`
      })
      // The rest stay offered; the panel closes once none are left
      const left = suggestions.filter(s => !pickedSuggestions.includes(s.title))
      setSuggestions(left.length > 0 ? left : null)
      if (left.length === 0) setSuggestOpen(false)
      setPickedSuggestions([])
    } catch (err: any) {
      setError(err.message || 'Failed to save goals')
      showToast({
        type: 'error',
        title: 'Goal Save Failed',
        message: err.message || 'Failed to save goals'
      })
    } finally {
      setSavingSuggestions(false)
    }
  }

  // Fills the New Goal form; nothing is saved until the user clicks Save Goal.
  const handleUseSuggestion = (suggestion: GoalSuggestion) => {
    resetForm()
    setTitle(suggestion.title)
    setObjectiveType(suggestion.objectiveType)
    setKeyMessage(suggestion.keyMessage)
    setCtas(
      ctaRows(singleGoalCta(suggestion.desiredAction, suggestion.targetUrl))
    )
    setError(null)
    setSuggestions(null)
    setSuggestOpen(false)
    setShowNewGoal(true)
    scrollToForm()
  }

  const submitGoal = async (): Promise<boolean> => {
    if (!title.trim()) {
      setError('Please provide a goal title.')
      return false
    }
    if (!keyMessage.trim()) {
      setError(
        'The Key Message to Land is required — the agent needs to know the exact belief to move.'
      )
      return false
    }

    setError(null)
    setIsSubmitting(true)

    const payload: GoalPayload = {
      title,
      objectiveType,
      keyMessage,
      // Blank rows are dropped on the server.
      ctas: ctas.map(({ action, url }) => ({ action, url })),
      linkStrategy,
      platforms: goalPlatforms,
      skillIds: goalSkillIds
    }

    try {
      if (editingGoalId) {
        const updated = await updateGoal(editingGoalId, accountId, payload)
        if (!updated.success) throw new Error(updated.error)
        showToast({
          type: 'success',
          title: 'Goal Updated',
          message: `Goal "${title.trim()}" updated successfully.`
        })
      } else {
        const created = await createGoal(accountId, payload)
        if (!created.success) throw new Error(created.error)
        showToast({
          type: 'success',
          title: 'Goal Saved',
          message: `Goal "${title.trim()}" created successfully.`
        })
      }

      // A goal made from the AI suggestion leaves the draft, so the next
      // visit does not offer it again.
      if (!editingGoalId && prefill.active && prefill.filled.length > 0) {
        dropSuggestedGoal()
      }
      prefill.markSaved()
      resetForm()
      setShowNewGoal(false)
      return true
    } catch (err: any) {
      setError(err.message || 'Failed to save goal')
      showToast({
        type: 'error',
        title: 'Goal Save Failed',
        message: err.message || 'Failed to save goal'
      })
      return false
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    void submitGoal()
  }

  // Confirmed by the ConfirmPopover around the delete button.
  const handleDelete = async (goalId: string) => {
    setActionId(goalId)
    try {
      const deleted = await deleteGoal(goalId, accountId)
      if (!deleted.success) throw new Error(deleted.error)
      showToast({
        type: 'info',
        title: 'Goal Deleted',
        message: 'Goal has been removed.'
      })
      setSelectedGoalIds(prev => prev.filter(id => id !== goalId))
      if (editingGoalId === goalId) {
        resetForm()
        setShowNewGoal(false)
      }
    } catch (err: any) {
      setError(err.message || 'Failed to delete goal')
      showToast({
        type: 'error',
        title: 'Delete Failed',
        message: err.message || 'Failed to delete goal'
      })
    } finally {
      setActionId(null)
    }
  }

  // A paused goal cannot be ticked or run; resuming makes it a normal goal.
  const handleResume = async (goalId: string) => {
    setActionId(goalId)
    try {
      const resumed = await resumeGoal(goalId, accountId)
      if (!resumed.success) throw new Error(resumed.error)
      showToast({
        type: 'success',
        title: 'Goal Resumed',
        message: 'The goal is active again. You can now select it for runs.'
      })
    } catch (err: any) {
      setError(err.message || 'Failed to resume goal')
      showToast({
        type: 'error',
        title: 'Resume Failed',
        message: err.message || 'Failed to resume goal'
      })
    } finally {
      setActionId(null)
    }
  }

  const parsedGoals = initialGoals.map(g => ({
    id: g.id,
    displayTitle: g.title,
    objectiveType: g.objective,
    keyMessage: g.keyMessage || '',
    ctas: goalCtasOf(g),
    linkStrategy: (g.linkStrategy === 'body'
      ? 'body'
      : 'first_comment') as GoalPayload['linkStrategy'],
    platforms: cleanGoalPlatforms(g.platforms),
    skillIds: Array.isArray(g.skillIds) ? g.skillIds : [],
    isActive: g.isActive
  }))

  // The goals, newest first, a page at a time. A new goal lands at the top,
  // so the list goes back to its first page to show it. A page emptied by a
  // deletion shows the last page.
  const [goalPage, setGoalPage] = useState(1)
  const newestGoalId = initialGoals[0]?.id
  const [shownNewestGoalId, setShownNewestGoalId] = useState(newestGoalId)
  if (newestGoalId !== shownNewestGoalId) {
    setShownNewestGoalId(newestGoalId)
    setGoalPage(1)
  }
  const { rows: pageGoals, pageInfo: goalPageInfo } = paginate(
    parsedGoals,
    goalPage,
    PAGE_SIZE
  )
  const goalListRef = useRef<HTMLDivElement>(null)

  const handleEdit = (goal: (typeof parsedGoals)[number]) => {
    setTitle(goal.displayTitle)
    setObjectiveType(
      OBJECTIVES.some(o => o.value === goal.objectiveType)
        ? (goal.objectiveType as GoalPayload['objectiveType'])
        : defaultObjective
    )
    setKeyMessage(goal.keyMessage)
    setCtas(ctaRows(goal.ctas))
    setLinkStrategy(goal.linkStrategy)
    setGoalPlatforms(goal.platforms)
    setGoalSkillIds(goal.skillIds)
    setEditingGoalId(goal.id)
    setShowNewGoal(true)
    scrollToForm()
  }

  const activeGoals = parsedGoals.filter(g => g.isActive)
  const activeCount = activeGoals.length
  const selectedActiveCount = selectedGoalIds.filter(id =>
    activeGoals.some(g => g.id === id)
  ).length
  // Any goal can be selected to delete it, paused ones too; ideas are only
  // generated for the active ones among them.
  const selectedGoals = parsedGoals.filter(g => selectedGoalIds.includes(g.id))
  const selectedCount = selectedGoals.length
  const allSelected =
    parsedGoals.length > 0 && selectedCount === parsedGoals.length

  const toggleGoalSelection = (goalId: string) => {
    setSelectedGoalIds(prev =>
      prev.includes(goalId)
        ? prev.filter(id => id !== goalId)
        : [...prev, goalId]
    )
  }

  /** Every goal, on every page. */
  const selectAll = () => {
    setSelectedGoalIds(parsedGoals.map(g => g.id))
  }

  const handleBulkDelete = async () => {
    const ids = selectedGoals.map(g => g.id)
    if (ids.length === 0) return
    setBulkDeleting(true)
    try {
      const res = await deleteGoals(ids, accountId)
      if (!res.success) throw new Error(res.error)
      const count = res.deleted.length
      showToast({
        type: 'info',
        title: count === 1 ? 'Goal Deleted' : 'Goals Deleted',
        message:
          count === 1 ? 'Goal has been removed.' : `${count} goals have been removed.`
      })
      setSelectedGoalIds([])
      if (editingGoalId && res.deleted.includes(editingGoalId)) {
        resetForm()
        setShowNewGoal(false)
      }
      setGoalPage(1)
    } catch (err: any) {
      setError(err.message || 'Failed to delete goals')
      showToast({
        type: 'error',
        title: 'Delete Failed',
        message: err.message || 'Failed to delete goals'
      })
    } finally {
      setBulkDeleting(false)
      setConfirmBulkDelete(false)
    }
  }

  const deselectAll = () => {
    setSelectedGoalIds([])
  }

  const handleGenerateForSelected = () => {
    const validSelected = selectedGoalIds.filter(id =>
      activeGoals.some(g => g.id === id)
    )
    if (validSelected.length > 0) {
      setGenerateFor(validSelected)
    } else if (activeCount > 0) {
      setGenerateFor(activeGoals.map(g => g.id))
    }
  }

  const handleGenerateForSingleGoal = async (goalId: string) => {
    if (generatingGoalId) return
    setGeneratingGoalId(goalId)
    setError(null)
    try {
      const res = await triggerNewRun([goalId])
      if (res.success && res.runId) {
        showToast({
          type: 'success',
          title: 'Run Started',
          message: 'Idea generation has started for this goal.'
        })
        router.push(`/runs/${res.runId}`)
        return
      }
      const errMsg = res.error || 'The run could not be started.'
      setError(errMsg)
      showToast({
        type: 'error',
        title: 'Run Failed',
        message: errMsg
      })
    } catch (err: any) {
      const errMsg = err?.message || 'The run could not be started.'
      setError(errMsg)
      showToast({
        type: 'error',
        title: 'Run Failed',
        message: errMsg
      })
    } finally {
      setGeneratingGoalId(null)
    }
  }

  const cancelForm = () => {
    resetForm()
    setShowNewGoal(false)
  }
  // "Goal #3" in the edit form's header: its place in creation order.
  const editingGoalIndex = parsedGoals.findIndex(g => g.id === editingGoalId)
  const editingGoalNumber =
    editingGoalIndex >= 0 ? parsedGoals.length - editingGoalIndex : null

  // The setup frame shows the step's title and description; its actions sit
  // at the top of the step instead of in a page header.
  const hasActions = !isEditing || !showNewGoal || activeCount > 0

  return (
    <div ref={topRef} className="w-full scroll-mt-4 space-y-8">
      {hasActions && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!isEditing && (
            // Icon only on phones, so the header's buttons stay on one row.
            <Menu
              label={isSuggesting ? 'Suggesting…' : 'Suggest Goals'}
              compact
              tour="suggest-goals"
              disabled={isSuggesting}
              icon={
                isSuggesting ? (
                  <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles aria-hidden className="text-accent h-3.5 w-3.5" />
                )
              }
              items={[
                ...(skillsOn
                  ? [
                      {
                        label: 'Suggest by skills',
                        icon: <Sparkles aria-hidden className="text-accent h-4 w-4" />,
                        onSelect: () => {
                          setSuggestMode('skills')
                          setSuggestOpen(true)
                        }
                      }
                    ]
                  : []),
                {
                  label: 'Suggest directly',
                  icon: <Zap aria-hidden className="text-accent h-4 w-4" />,
                  // The tour's goals step is done once suggesting starts.
                  tour: 'suggest-goals-run',
                  onSelect: () => {
                    setSuggestMode('direct')
                    setSuggestOpen(true)
                    void handleSuggest(null)
                  }
                }
              ]}
            />
          )}
          {!showNewGoal && (
            <button
              type="button"
              onClick={() => {
                resetForm()
                setShowNewGoal(true)
              }}
              className="border-border bg-surface text-foreground hover:bg-surface-hover flex h-8 items-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-medium transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              New<span className="hidden sm:inline"> Goal</span>
            </button>
          )}
          {activeCount > 0 && (
            <button
              type="button"
              onClick={handleGenerateForSelected}
              data-tour="generate-ideas"
              className="bg-accent hover:bg-accent-hover text-background flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium shadow-sm transition-colors cursor-pointer"
            >
              <Wand2 className="h-3.5 w-3.5" />
              {selectedActiveCount > 0
                ? `Generate ideas (${selectedActiveCount})`
                : 'Generate ideas'}
            </button>
          )}
        </div>
      )}

      <GenerateRunDialog
        open={generateFor !== null}
        onClose={() => setGenerateFor(null)}
        picker={picker}
        initialSelected={generateFor ?? undefined}
        lockSelection={selectedActiveCount > 0}
      />

      {error && (
        <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-4 text-sm text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}

      <PrefillBanner
        section="goals"
        prefill={prefill}
        note="Saving creates a new goal. Your existing goals are not changed."
      />

      {/* Suggested goals: skills first (or straight to the goals when suggested directly); picking one only fills the form */}
      {suggestOpen && !isEditing && (
        <div className="border-border bg-surface space-y-4 rounded-xl border p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-foreground flex items-center gap-2 text-base font-semibold">
                <Sparkles className="text-accent h-4 w-4" />
                Suggested Goals
              </h2>
              <p className="text-muted mt-1 text-xs">
                {suggestMode === 'direct'
                  ? suggestions
                    ? 'Based on your saved profile. Tick the ones you want and save them together, or edit one first.'
                    : isSuggesting
                      ? 'Suggesting goals from your saved profile…'
                      : 'Built on your saved profile. Click Suggest.'
                  : suggestions
                    ? 'Based on your saved profile and the skills below. Tick the ones you want and save them together, or edit one first.'
                    : 'Built on your saved profile. Pick the skills they should follow, then click Suggest.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setSuggestOpen(false)
                setSuggestions(null)
                setPickedSuggestions([])
              }}
              aria-label="Dismiss suggestions"
              className="text-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            {suggestMode === 'skills' && (
              <SkillPicker
                className="min-w-0 flex-1"
                target={{
                  contentTypes: ['ideas'],
                  platforms: platforms.length > 0 ? platforms : [DEFAULT_PLATFORM_ID]
                }}
                value={suggestSkillIds}
                onChange={setSuggestSkillIds}
                disabled={isSuggesting}
                // Opens with the panel, or on switching from direct suggestions.
                defaultOpen
              />
            )}
            <button
              type="button"
              onClick={() => void handleSuggest()}
              // The tour's goals step is done once suggesting starts.
              data-tour="suggest-goals-run"
              disabled={isSuggesting || savingSuggestions}
              className={cn(
                'flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                suggestions
                  ? 'border-border bg-surface text-foreground hover:bg-surface-hover border'
                  : 'bg-accent hover:bg-accent-hover text-background shadow-sm'
              )}
            >
              {isSuggesting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className={cn('h-3.5 w-3.5', suggestions && 'text-accent')} />
              )}
              {isSuggesting ? 'Suggesting…' : suggestions ? 'Suggest again' : 'Suggest'}
            </button>
          </div>
          {suggestions && (
          <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {suggestions.map(s => {
              const picked = pickedSuggestions.includes(s.title)
              return (
              <div
                key={s.title}
                // A click anywhere on the card ticks it; its buttons keep theirs
                onClick={e => {
                  if ((e.target as HTMLElement).closest('button, input, label')) return
                  toggleSuggestion(s.title)
                }}
                className={cn(
                  'flex cursor-pointer flex-col gap-3 rounded-lg border p-4 transition-colors',
                  picked
                    ? 'border-brand/60 bg-brand/5 ring-brand/30 ring-1'
                    : 'border-border bg-surface-hover/40 hover:border-foreground/20'
                )}
              >
                <div className="flex items-center gap-2.5">
                  <label className="-m-1.5 flex shrink-0 cursor-pointer p-1.5">
                    <input
                      type="checkbox"
                      checked={picked}
                      onChange={() => toggleSuggestion(s.title)}
                      aria-label={`Select ${s.title}`}
                      className="accent-brand h-4 w-4 cursor-pointer"
                    />
                  </label>
                  <span className="bg-accent/10 text-accent self-start rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase">
                    {OBJECTIVES.find(
                      o => o.value === s.objectiveType
                    )?.label.split(' (')[0] ?? s.objectiveType}
                  </span>
                </div>
                <p className="text-foreground text-sm font-semibold">
                  {s.title}
                </p>
                <p className="text-muted text-xs leading-relaxed">
                  {s.keyMessage}
                </p>
                {s.desiredAction && (
                  <p className="text-muted text-xs">
                    <span className="text-foreground font-medium">
                      CTA:
                    </span>{' '}
                    {s.desiredAction}
                  </p>
                )}
                {s.basedOn && (
                  <p className="text-muted text-[11px]">
                    Based on: {s.basedOn}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => handleUseSuggestion(s)}
                  className="border-border text-foreground hover:bg-surface-hover mt-auto h-7 rounded-lg border px-2.5 text-xs font-medium"
                >
                  Edit before saving
                </button>
              </div>
              )
            })}
          </div>
          <div className="border-border flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <button
              type="button"
              onClick={() =>
                setPickedSuggestions(
                  pickedSuggestions.length === suggestions.length
                    ? []
                    : suggestions.map(s => s.title)
                )
              }
              className="text-muted hover:text-foreground inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium"
            >
              {pickedSuggestions.length === suggestions.length ? (
                <CheckSquare className="text-accent h-3.5 w-3.5" />
              ) : pickedSuggestions.length > 0 ? (
                <SquareMinus className="text-accent h-3.5 w-3.5" />
              ) : (
                <Square className="h-3.5 w-3.5" />
              )}
              {pickedSuggestions.length === suggestions.length
                ? 'Deselect all'
                : `Select all (${suggestions.length})`}
            </button>
            <button
              type="button"
              onClick={() => void handleSaveSuggestions()}
              disabled={pickedSuggestions.length === 0 || savingSuggestions}
              className="bg-accent hover:bg-accent-hover text-background flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              {savingSuggestions ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              {savingSuggestions
                ? 'Saving…'
                : pickedSuggestions.length > 0
                  ? `Save ${pickedSuggestions.length === suggestions.length && suggestions.length > 1 ? 'all ' : ''}${pickedSuggestions.length} goal${pickedSuggestions.length === 1 ? '' : 's'}`
                  : 'Save selected goals'}
            </button>
          </div>
          </>
          )}
        </div>
      )}

      {/* New / Edit Goal Form */}
      {showNewGoal && (
        <form
          onSubmit={handleSubmit}
          className="border-border bg-surface overflow-hidden rounded-xl border"
        >
          <div className="border-border flex items-center justify-between gap-3 border-b px-5 py-4 sm:px-6">
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <h2 className="text-foreground flex items-center gap-2 text-base font-semibold">
                {editingGoalId ? (
                  <Edit2 className="text-muted h-4 w-4" />
                ) : (
                  <Compass className="text-muted h-4 w-4" />
                )}
                {editingGoalId ? 'Edit Goal' : 'New Goal'}
              </h2>
              <span className="border-border text-muted rounded-full border px-2 py-0.5 text-[11px] font-medium">
                {editingGoalNumber ? `Goal #${editingGoalNumber} · ` : ''}
                {OBJECTIVE_LABELS[objectiveType]?.split(' (')[0] ??
                  objectiveType}
              </span>
            </div>
            {initialGoals.length > 0 && (
              <button
                type="button"
                onClick={cancelForm}
                className="text-muted hover:text-foreground shrink-0 text-xs font-medium"
              >
                Cancel
              </button>
            )}
          </div>

          <div className="space-y-5 px-5 py-5 sm:px-6">
            {/* Title & Objective */}
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <FormField
                label="Goal Title"
                hint="What you want to achieve with your posts"
                required
              >
                <TextField
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  placeholder="e.g. Become known for our core expertise"
                  required
                />
              </FormField>

              <FormField
                label="Objective"
                hint="The kind of result the posts aim for"
                required
              >
                <Select
                  value={objectiveType}
                  onChange={e =>
                    setObjectiveType(
                      e.target.value as GoalPayload['objectiveType']
                    )
                  }
                >
                  {/* This identity's objectives, and a saved goal's own
                      when it is from the other set. */}
                  {OBJECTIVES.filter(
                    o =>
                      objectiveChoices.includes(o.value) ||
                      o.value === objectiveType
                  ).map(o => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            {/* Where its posts go: offered once there is a choice. */}
            {(platforms.length > 1 || goalPlatforms.length > 0) && (
              <GoalPlatformsPicker
                platforms={PLATFORM_IDS.filter(
                  p => platforms.includes(p) || goalPlatforms.includes(p)
                )}
                value={goalPlatforms}
                onChange={setGoalPlatforms}
              />
            )}

            <FormField
              label="Key Message"
              hint="The one belief every post for this goal should leave readers with"
              required
            >
              <TextArea
                rows={3}
                maxRows={10}
                value={keyMessage}
                onChange={e => setKeyMessage(e.target.value)}
                required
                placeholder="e.g. Most teams fix this problem with more tools; the real fix is a simpler process."
              />
            </FormField>

            {/* Calls to action, each with its own link */}
            <div className="min-w-0">
              <p className="text-foreground text-sm font-medium">
                Calls to Action
                <span className="text-muted font-normal"> (Optional)</span>
              </p>
              <p className="text-muted mt-0.5 text-xs">
                What readers are asked to do. Each post asks for one: the one
                its argument leads to, with that one&apos;s link.
              </p>
              <ul className="mt-2 space-y-2">
                {ctas.map((cta, index) => (
                  <li
                    key={cta.key}
                    className="grid grid-cols-[1fr_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                  >
                    <div className="relative col-start-1 row-start-1 min-w-0">
                      <MessageSquare className="text-muted pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
                      <input
                        value={cta.action}
                        onChange={e =>
                          updateCta(cta.key, { action: e.target.value })
                        }
                        aria-label={`Call to action ${index + 1}`}
                        placeholder={
                          index === 0
                            ? 'e.g. Book a free consultation'
                            : 'e.g. Download the checklist'
                        }
                        className={cn(FIELD_CLASS, 'pl-9')}
                      />
                    </div>
                    <div className="relative col-start-1 row-start-2 min-w-0 sm:col-start-2 sm:row-start-1">
                      <LinkIcon className="text-muted pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
                      <input
                        type="url"
                        value={cta.url}
                        onChange={e =>
                          updateCta(cta.key, { url: e.target.value })
                        }
                        aria-label={`Link for call to action ${index + 1}`}
                        placeholder="Link (optional) https://…"
                        className={cn(FIELD_CLASS, 'pl-9')}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => removeCta(cta.key)}
                      disabled={
                        ctas.length === 1 && !cta.action && !cta.url
                      }
                      aria-label={`Remove call to action ${index + 1}`}
                      title="Remove"
                      className="text-muted hover:text-foreground hover:bg-surface-hover col-start-2 row-start-1 flex h-9 w-9 items-center justify-center self-center rounded-lg transition-colors disabled:invisible sm:col-start-3"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
              {ctas.length < MAX_GOAL_CTAS && (
                <button
                  type="button"
                  onClick={() => setCtas(prev => [...prev, ctaRow()])}
                  className="text-accent hover:text-accent-hover mt-2 inline-flex items-center gap-1.5 text-xs font-medium"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add another call to action
                </button>
              )}
              {/* The placement only matters once there is a link to place. */}
              {hasCtaLink && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-muted shrink-0 text-xs">
                    Put links in
                  </span>
                  <Select
                    value={linkStrategy}
                    onChange={e =>
                      setLinkStrategy(
                        e.target.value as GoalPayload['linkStrategy']
                      )
                    }
                  >
                    <option value="first_comment">
                      First comment (better reach)
                    </option>
                    <option value="body">Post body</option>
                  </Select>
                </div>
              )}
            </div>

            {/* Not a FormField: a label around the picker would steal its clicks. */}
            {skillsOn && (
            <div className="min-w-0">
              <span className="text-foreground block text-sm font-medium">
                Skills <span className="text-muted font-normal">(Optional)</span>
              </span>
              <span className="text-muted mt-0.5 block text-xs">
                Every idea, post and blog for this goal follows the skills
                ticked here. Always on skills are used anyway.
              </span>
              <SkillPicker
                className="mt-2"
                extraOnly
                target={{
                  contentTypes: [...SKILL_CONTENT_TYPES],
                  platforms:
                    goalPlatforms.length > 0
                      ? goalPlatforms
                      : platforms.length > 0
                        ? platforms
                        : [DEFAULT_PLATFORM_ID]
                }}
                value={goalSkillIds}
                onChange={setGoalSkillIds}
                disabled={isSubmitting}
              />
            </div>
            )}
          </div>

          <div className="border-border bg-surface-hover/30 flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3.5 sm:px-6">
            <p className="text-muted text-xs">
              Fields marked{' '}
              <span className="text-rose-600 dark:text-rose-400">*</span> are
              required
            </p>
            <div className="flex items-center gap-2">
              {initialGoals.length > 0 && (
                <button
                  type="button"
                  onClick={cancelForm}
                  className="border-border text-foreground hover:bg-surface-hover flex h-8 items-center rounded-lg border px-3.5 text-[13px] font-medium transition-colors"
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                disabled={isSubmitting}
                className="bg-accent hover:bg-accent-hover text-background flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium shadow-sm transition-colors disabled:opacity-50"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Saving goal…
                  </>
                ) : (
                  <>
                    {editingGoalId ? 'Update Goal' : 'Save Goal'}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Goals List — hidden while editing */}
      {!isEditing && (
        <div ref={goalListRef} className="scroll-mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-foreground flex items-center gap-2 text-base font-semibold">
              <Target className="text-accent h-4 w-4" />
              Your Goals
              <span className="bg-surface-hover text-muted rounded-full px-2 py-0.5 text-xs font-medium tabular-nums">
                {parsedGoals.length}
              </span>
            </h2>

            {parsedGoals.length > 0 && (
              <button
                type="button"
                onClick={allSelected ? deselectAll : selectAll}
                className="border-border text-foreground hover:bg-surface-hover flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors"
              >
                {/* Reads like a checkbox: empty, partly or fully ticked. */}
                {allSelected ? (
                  <CheckSquare className="text-accent h-3.5 w-3.5" />
                ) : selectedCount > 0 ? (
                  <SquareMinus className="text-accent h-3.5 w-3.5" />
                ) : (
                  <Square className="text-muted h-3.5 w-3.5" />
                )}
                {allSelected
                  ? 'Deselect all'
                  : `Select all (${parsedGoals.length})`}
              </button>
            )}
          </div>

          {parsedGoals.length === 0 ? (
            <div className="border-border bg-surface rounded-xl border border-dashed py-12 text-center">
              <p className="text-foreground text-sm font-medium">
                No goals defined yet
              </p>
              <p className="text-muted mt-1 text-xs">
                Create your first goal above. Every run writes toward the
                goals you pick for it.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 docked-tight:grid-cols-2">
                {pageGoals.map(g => {
                  const isSelected = selectedGoalIds.includes(g.id)
                  const busy = actionId === g.id
                  return (
                    <div
                      key={g.id}
                      // A click anywhere on a card ticks it; its own buttons
                      // and the checkbox keep their click.
                      onClick={e => {
                        if (
                          (e.target as HTMLElement).closest(
                            'button, a, input, label, [role="menu"]'
                          )
                        ) {
                          return
                        }
                        toggleGoalSelection(g.id)
                      }}
                      className={cn(
                        'flex min-w-0 flex-col rounded-xl border p-5 transition-colors',
                        isSelected
                          ? 'border-brand/60 bg-brand/5 ring-brand/30 ring-1'
                          : g.isActive
                            ? 'border-border bg-surface hover:border-foreground/20'
                            : 'border-border bg-surface/50 hover:border-foreground/20',
                        'cursor-pointer'
                      )}
                    >
                      {/* Checkbox, objective and the card's menu */}
                      <div className="flex items-center gap-2.5">
                        <label
                          className="-m-1.5 flex shrink-0 cursor-pointer p-1.5"
                          title={
                            isSelected
                              ? 'Deselect goal'
                              : g.isActive
                                ? 'Select goal to generate ideas or delete it'
                                : 'Select goal to delete it. Resume it to generate ideas.'
                          }
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleGoalSelection(g.id)}
                            aria-label={`Select ${g.displayTitle}`}
                            className="accent-brand h-4 w-4 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                          />
                        </label>
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                          <ObjectiveBadge objective={g.objectiveType} />
                          {!g.isActive && (
                            <span className="bg-surface-hover text-muted rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase">
                              Paused
                            </span>
                          )}
                          {goalPlatformsLabel(g.platforms) && (
                            <span className="border-border text-muted rounded-full border px-2 py-0.5 text-[10px] font-medium">
                              {goalPlatformsLabel(g.platforms)}
                            </span>
                          )}
                        </div>
                        {busy || generatingGoalId === g.id ? (
                          <Loader2 className="text-muted h-4 w-4 shrink-0 animate-spin" />
                        ) : (
                          <Menu
                            label={`Actions for ${g.displayTitle}`}
                            iconOnly
                            icon={<MoreHorizontal aria-hidden className="h-4 w-4" />}
                            items={[
                              g.isActive
                                ? {
                                    label: 'Generate ideas for this goal',
                                    icon: <Wand2 aria-hidden className="h-4 w-4" />,
                                    disabled:
                                      generatingGoalId !== null || isSuggesting,
                                    onSelect: () =>
                                      void handleGenerateForSingleGoal(g.id)
                                  }
                                : {
                                    label: 'Resume goal',
                                    icon: <Play aria-hidden className="h-4 w-4" />,
                                    onSelect: () => void handleResume(g.id)
                                  },
                              {
                                label: 'Edit goal',
                                icon: <Edit2 aria-hidden className="h-4 w-4" />,
                                onSelect: () => handleEdit(g)
                              },
                              {
                                label: 'Delete goal',
                                icon: <Trash2 aria-hidden className="h-4 w-4" />,
                                tone: 'danger',
                                onSelect: () => setConfirmDeleteId(g.id)
                              }
                            ]}
                          />
                        )}
                      </div>

                      <div
                        className={cn(
                          'flex min-w-0 flex-1 flex-col',
                          !g.isActive && 'opacity-70'
                        )}
                      >
                        <h3 className="text-foreground mt-4 text-xl leading-tight font-bold tracking-tight break-words sm:text-2xl">
                          {g.displayTitle}
                        </h3>

                        {g.keyMessage && (
                          <div className="mt-4 text-sm leading-relaxed">
                            <p className="text-foreground font-semibold">
                              Key Message:
                            </p>
                            <p className="text-foreground/80 mt-0.5 break-words">
                              &quot;{g.keyMessage}&quot;
                            </p>
                          </div>
                        )}

                        {/* What the reader should do, then how far it has got */}
                        <div className="mt-auto space-y-3 pt-5">
                          <div className="flex flex-wrap items-center gap-2">
                            {g.ctas.length > 0 ? (
                              g.ctas.map((cta, i) => (
                                // The step, with its link on a line of its own
                                // so neither is cut short on a narrow card.
                                <div
                                  key={i}
                                  className="border-border bg-surface-hover/50 text-foreground flex w-full min-w-0 flex-col gap-1 rounded-lg border px-2.5 py-1.5 text-xs"
                                  title={[
                                    cta.action,
                                    cta.url &&
                                      `${cta.url} · ${
                                        g.linkStrategy === 'body'
                                          ? 'in post body'
                                          : 'in first comment'
                                      }`
                                  ]
                                    .filter(Boolean)
                                    .join('\n')}
                                >
                                  {cta.action && (
                                    <span className="flex min-w-0 items-center gap-1.5">
                                      <MessageSquare className="text-muted h-3.5 w-3.5 shrink-0" />
                                      <span className="truncate">
                                        CTA: {cta.action}
                                      </span>
                                    </span>
                                  )}
                                  {cta.url && (
                                    <span className="text-muted flex min-w-0 items-center gap-1.5">
                                      <LinkIcon className="h-3.5 w-3.5 shrink-0" />
                                      <span className="truncate">{cta.url}</span>
                                    </span>
                                  )}
                                </div>
                              ))
                            ) : (
                              <span className="text-muted text-xs">
                                No CTA added
                              </span>
                            )}
                            {skillsOn && (() => {
                              const names = g.skillIds.flatMap(id => {
                                const skill = skillLibrary.skills.find(
                                  s => s.id === id && s.active
                                )
                                return skill ? [skill.name] : []
                              })
                              return names.length > 0 ? (
                                <span
                                  className="border-border text-muted inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs"
                                  title={`Skills: ${names.join(', ')}`}
                                >
                                  <Sparkles className="text-accent h-3.5 w-3.5 shrink-0" />
                                  <span className="truncate">{names.join(', ')}</span>
                                </span>
                              ) : null
                            })()}
                          </div>
                          <p className="text-muted text-[11px] tabular-nums">
                            {usageLabel(usage[g.id])}
                          </p>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
              <Pagination
                {...goalPageInfo}
                noun="goals"
                variant="footer"
                onPageChange={setGoalPage}
                scrollTarget={goalListRef}
              />
            </div>
          )}
        </div>
      )}

      {confirmDeleteId && (
        <ConfirmDialog
          title="Delete this goal?"
          description={
            (usage[confirmDeleteId]?.ideas ?? 0) > 0
              ? 'The goal will be permanently removed. Ideas already made for it keep its message, so their posts still land it.'
              : 'The goal will be permanently removed.'
          }
          confirmLabel="Delete"
          pendingLabel="Deleting…"
          pending={actionId === confirmDeleteId}
          onCancel={() => setConfirmDeleteId(null)}
          onConfirm={async () => {
            await handleDelete(confirmDeleteId)
            setConfirmDeleteId(null)
          }}
        />
      )}

      {confirmBulkDelete && selectedCount > 0 && (
        <ConfirmDialog
          title={
            selectedCount === 1
              ? 'Delete this goal?'
              : allSelected
                ? `Delete all ${selectedCount} goals?`
                : `Delete ${selectedCount} goals?`
          }
          description={
            selectedGoals.some(g => (usage[g.id]?.ideas ?? 0) > 0)
              ? `${selectedCount === 1 ? 'The goal' : 'These goals'} will be permanently removed. Ideas already made for them keep their message, so their posts still land it.`
              : `${selectedCount === 1 ? 'The goal' : 'These goals'} will be permanently removed.`
          }
          confirmLabel={selectedCount === 1 ? 'Delete' : `Delete ${selectedCount}`}
          pendingLabel="Deleting…"
          pending={bulkDeleting}
          onCancel={() => setConfirmBulkDelete(false)}
          onConfirm={handleBulkDelete}
        />
      )}

      {/* Selection bar, pinned to the bottom of the step while it scrolls */}
      {!isEditing && (activeCount > 0 || selectedCount > 0) && (
        <div className="border-border bg-surface/95 sticky bottom-0 z-10 -mx-4 -mb-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t px-4 py-3 backdrop-blur sm:-mx-6 sm:-mb-5 sm:px-6">
          <p className="text-sm">
            <span className="text-foreground font-semibold tabular-nums">
              {selectedCount > 0
                ? `${selectedCount} goal${selectedCount === 1 ? '' : 's'} selected`
                : 'No goals selected'}
            </span>
            <span className="text-muted hidden sm:inline">
              {' '}
              ·{' '}
              {selectedCount > 0
                ? selectedActiveCount > 0
                  ? 'Generate ideas for the active ones, or delete them'
                  : 'Delete them, or resume them to generate ideas'
                : 'Pick goals, or generate for all active goals'}
            </span>
          </p>
          {selectedCount > 0 && (
            <button
              type="button"
              onClick={() => setConfirmBulkDelete(true)}
              disabled={bulkDeleting}
              className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-rose-500/40 px-3 text-[13px] font-medium text-rose-600 transition-colors hover:bg-rose-500/10 disabled:cursor-not-allowed disabled:opacity-60 dark:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {allSelected && selectedCount > 1
                ? 'Delete all'
                : `Delete (${selectedCount})`}
            </button>
          )}
          {activeCount > 0 && (
            <button
              type="button"
              onClick={handleGenerateForSelected}
              className="bg-accent hover:bg-accent-hover text-background flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium shadow-sm transition-colors"
            >
              {selectedActiveCount > 0
                ? `Generate Ideas (${selectedActiveCount} selected)`
                : `Generate Ideas (all ${activeCount})`}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The objective as a coloured pill, one colour per objective, so goals with
 * different aims tell apart at a glance.
 */
const OBJECTIVE_BADGE: Record<string, string> = {
  lead_gen:
    'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  authority: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  awareness:
    'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300',
  engagement:
    'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300',
  recruiting:
    'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
  community: 'border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300',
  grow_audience:
    'border-pink-500/30 bg-pink-500/10 text-pink-700 dark:text-pink-300',
  entertain:
    'border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-300',
  promote:
    'border-fuchsia-500/30 bg-fuchsia-500/10 text-fuchsia-700 dark:text-fuchsia-300',
  collabs: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
}

function ObjectiveBadge({ objective }: { objective: string }) {
  const label =
    OBJECTIVES.find(o => o.value === objective)?.label.split(' (')[0] ??
    objective.replace(/_/g, ' ')
  return (
    <span
      className={cn(
        'rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase',
        OBJECTIVE_BADGE[objective] ?? 'border-accent/30 bg-accent/10 text-accent'
      )}
    >
      {label}
    </span>
  )
}

/** "3 ideas · 1 post" for a goal's card. */
function usageLabel(usage: { ideas: number; posts: number } | undefined) {
  const ideas = usage?.ideas ?? 0
  const posts = usage?.posts ?? 0
  if (ideas === 0) return 'No ideas yet'
  return `${ideas} idea${ideas === 1 ? '' : 's'} · ${posts} post${posts === 1 ? '' : 's'}`
}

/**
 * The platforms a goal's posts go on: every platform, or only the ones
 * picked. Picking every platform the identity posts on is the same as all.
 */
function GoalPlatformsPicker({
  platforms,
  value,
  onChange
}: {
  platforms: PlatformId[]
  value: PlatformId[]
  onChange: (next: PlatformId[]) => void
}) {
  const all = value.length === 0
  const toggle = (platform: PlatformId) => {
    const next = value.includes(platform)
      ? value.filter(p => p !== platform)
      : PLATFORM_IDS.filter(p => p === platform || value.includes(p))
    onChange(platforms.every(p => next.includes(p)) ? [] : next)
  }
  const chip = (on: boolean) =>
    cn(
      'inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors',
      on
        ? 'border-accent/50 bg-accent/10 text-foreground'
        : 'border-border text-muted hover:text-foreground'
    )
  const only = value.map(p => PLATFORMS[p].label).join(', ')
  return (
    <fieldset className="min-w-0">
      <legend className="text-foreground mb-2 text-sm font-medium">
        Posts on
      </legend>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          aria-pressed={all}
          onClick={() => onChange([])}
          className={chip(all)}
        >
          All platforms
        </button>
        {platforms.map(platform => (
          <button
            key={platform}
            type="button"
            aria-pressed={value.includes(platform)}
            onClick={() => toggle(platform)}
            className={chip(value.includes(platform))}
          >
            <PlatformMark platform={platform} className="h-3.5 w-3.5" />
            {PLATFORMS[platform].label}
          </button>
        ))}
      </div>
      <p className="text-muted mt-1.5 text-[11px] leading-relaxed">
        {all
          ? 'Ideas for this goal can go on any platform you post on.'
          : `Ideas for this goal go only on ${only}. Runs for other platforms leave it out.`}
      </p>
    </fieldset>
  )
}

/** A form field with its label, an optional hint under it, and the control. */
function FormField({
  label,
  hint,
  required = false,
  optional = false,
  children
}: {
  label: string
  hint?: string
  required?: boolean
  optional?: boolean
  children: React.ReactNode
}) {
  return (
    <label className="block min-w-0">
      <span className="text-foreground block text-sm font-medium">
        {label}
        {required && (
          <span className="text-rose-600 dark:text-rose-400"> *</span>
        )}
        {optional && (
          <span className="text-muted font-normal"> (Optional)</span>
        )}
      </span>
      {hint && <span className="text-muted mt-0.5 block text-xs">{hint}</span>}
      <span className="mt-2 block">{children}</span>
    </label>
  )
}
