'use client'

import { SkillsUsedNote } from '@/components/skills/skill-picker'
import { buttonClassName } from '@/components/button'
import { FIELD_CLASS, TextArea, TextField } from '@/components/ui/field'
import { StatusChip } from '@/components/ui/status-chip'
import { FOCUS_RING } from '@/components/ui/tone'
import { cn } from '@/lib/cn'
import { CarouselViewer } from '@/components/carousel/carousel-viewer'
import { SlidesPanel } from '@/components/carousel/slides-panel'
import { VideoPanel } from '@/components/video/video-panel'
import { UploadedVideoPanel } from '@/components/video/uploaded-video-panel'
import { EditedVideoPanel } from '@/components/video/edited-video-panel'
import { uploadedMediaOf } from '~/lib/media-upload/rules'
import { PostCostCard } from '@/components/post-cost'
import { isVideoFormat, VIDEO_GENERATION_ENABLED } from '@/lib/video/formats'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { PostTypePicker } from '@/components/post-type-picker'
import { PublishChecks } from '@/components/publish-checks'
import type { SlideView } from '@/lib/carousel/types'
import { PageHeader, type Crumb } from '@/components/page-header'
import { PlatformMark } from '@/components/platform-mark'
import { PostPreview } from '@/components/post-preview'
import { usePlatformPublishing } from '@/components/publishing-header-button'
import { showToast } from '@/components/toast-notification'
import {
  VariantPreview,
  previewTitle,
  type PreviewVideo
} from '@/components/variant-preview'
import {
  BACKGROUND_PATTERNS,
  BRAND_THEME_PATH,
  FOOTER_MAX_LENGTH,
  IMAGE_STYLE_CHOICES,
  LIKE_MY_POSTS,
  imageStyleLabel,
  isPictureStyle,
  renderingStyleOf,
  type BackgroundPattern,
  type ImageStyleChoice
} from '@/lib/brand/theme'
import {
  formatAbsoluteDate,
  formatAbsoluteDateTime,
  formatRelativeDate
} from '@/lib/format-date'
import {
  FORMATS,
  PLATFORMS,
  captionMeter,
  carouselWording,
  copyText,
  formatOf,
  resolveMediaFormat,
  suggestsCarousel,
  supportsMediaFormat,
  validatePost,
  type FormatId,
  type MediaFormat
} from '@/lib/formats'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import { initialsOf } from '@/lib/initials'
import { SHAPE_SIZES } from '@/lib/media/canvas/spec'
import {
  DIAGRAM_TYPE_CHOICES,
  ENHANCE_SUGGESTIONS,
  IMAGE_PROMPT_MAX_WORDS,
  countWords,
  validateImagePrompt,
  validateImageUrl,
  validateProductLink,
  withSuggestion,
  validateReferenceDimensions,
  validateReferenceFile,
  validateStockQuery,
  type DiagramTypeChoice
} from '@/lib/media/image-input'
import { IMAGE_STYLE_ICONS } from '@/components/image-style-icons'
import {
  isReviewerChosenSource,
  reviewerSourceLabel
} from '@/lib/media/media-source'
import { getUserFacingRelevance } from '@/lib/media/relevance-label'
import { getPlatform } from '@/lib/platforms'
import { platformPostText, toPlatformText } from '@/lib/post-text'
import { canPublishFormat } from '@/lib/publishing/platform'
import { isOnPlatform } from '@/lib/publishing/status'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleStop,
  Clapperboard,
  Columns2,
  Copy,
  Download,
  Edit2,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  History,
  Info,
  Layers,
  LayoutGrid,
  Loader2,
  MessageSquare,
  Network,
  Palette,
  Paperclip,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  WandSparkles,
  Workflow,
  X,
  ZoomIn
} from 'lucide-react'
import dynamic from 'next/dynamic'
import Image from 'next/image'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type Dispatch,
  type Ref,
  type SetStateAction
} from 'react'
import {
  approveDraft,
  deleteDraft,
  regeneratePostMediaAction,
  rejectDraft,
  removePostMediaAction,
  saveImageSettings,
  setDraftHidden,
  setPostMediaFormat,
  switchPostVersion,
  updateDraft,
  updatePostMediaAction
} from './actions'
import { IdeaVersions } from './add-version-menu'
import {
  currentMediaJob,
  startMediaJob,
  trackPostsPage,
  type MediaJobOutcome
} from './media-jobs'
import {
  DeletedFromPlatformTag,
  deletedFromPlatformAt,
  PostProgress
} from './post-status'
import {
  MediaRegenerateControl,
  GenerateFromVersionsDialog,
  RegenerateControl,
  VersionSwitcher
} from './post-versions'
import type { PostVersionText } from '@/lib/post-version-meta'
import type { BrandSummary, PostDetail } from './posts-client'
import { getPostPublication } from './publish-actions'
import { PublishControls } from './publish-controls'
// Every change below is called out with markDataChanged(): the actions no
// longer revalidate the page (see RefreshOnBack).
import { markDataChanged } from '@/components/refresh-on-back'
import { PostGapPanel } from '@/components/content-gaps/post-gap-panel'
import type { AppliedPostGap } from '@/lib/content-gaps/service'

// Only shown when an image is zoomed, so it loads then.
const ImageLightbox = dynamic(
  () => import('@/components/image-lightbox').then(m => m.ImageLightbox),
  { ssr: false }
)

// The diagram picker, for minimal graphic design: Auto (null) lets the art
// director choose per post.
const DIAGRAM_TYPE_OPTIONS = [
  {
    value: null,
    label: 'Auto',
    description: 'Picks the diagram that fits the post best.',
    icon: Sparkles
  },
  ...DIAGRAM_TYPE_CHOICES.map(choice => ({
    ...choice,
    icon: {
      hub_spoke: Network,
      flow: Workflow,
      stack: Layers,
      cards: LayoutGrid,
      comparison: Columns2
    }[choice.value]
  }))
]

/** Shown on Approve, Reject and Publish while Regenerate or Restore runs. */
const NEW_TEXT_ON_ITS_WAY =
  'A new version of the text is on its way; read it once it is in'

/** What a reference image can be. */
const REFERENCE_IMAGE_TYPES = 'image/png,image/jpeg,image/webp'

/** The preview column's Copy, Regenerate and Edit: small outlined buttons. */
const TOOL_BUTTON = buttonClassName({
  variant: 'secondary',
  size: 'sm',
  className: `px-3 ${FOCUS_RING}`
})

/**
 * One post on its own page (/posts/[id]): its preview, text editing, image,
 * and the review and publishing steps, in that order of reading. The list of
 * every post is /posts; `back` returns to it with its filters as left (or
 * to the Schedule, when it was opened there).
 */
/** The same video to show: by its row while it has one, else by its link and note. */
function sameVideo(a: PreviewVideo | null, b: PreviewVideo | null): boolean {
  if (a === b) return true
  if (!a || !b || a.note !== b.note) return false
  return a.id !== null ? a.id === b.id : a.url === b.url
}

/** A post's version numbers once a save put `versionNumber` in use. */
function versionsAfterSave(
  post: PostDetail,
  versionNumber: number
): Pick<PostDetail, 'versionNumber' | 'latestVersion'> {
  return {
    versionNumber,
    latestVersion: Math.max(post.latestVersion ?? 1, versionNumber)
  }
}

export function PostDetailClient({
  initialPost,
  initialVersions,
  back,
  listQuery,
  nextReviewId = null,
  brand,
  enabledFormats = ['linkedin.post']
}: {
  initialPost: PostDetail
  /** Every post of the post's idea (this one included), for Platforms. */
  initialVersions: PostDetail[]
  /** Where Back goes: the posts list with its filters, or the Schedule. */
  back: Crumb
  /** Those filters as a query string, carried to another version's page. */
  listQuery: string
  /** The next post awaiting review, offered once this one is decided. */
  nextReviewId?: string | null
  brand: BrandSummary
  /** The formats the identity has turned on, for "Add a version". */
  enabledFormats?: FormatId[]
}) {
  const router = useRouter()
  const hasMounted = useHasMounted()

  // The open post and its idea's other versions. Every change below is made
  // to this copy, so the page shows it at once.
  const [posts, setPosts] = useState<PostDetail[]>(() =>
    initialVersions.some(p => p.id === initialPost.id)
      ? initialVersions
      : [initialPost, ...initialVersions]
  )
  const activePost: PostDetail =
    posts.find(p => p.id === initialPost.id) ?? initialPost
  const postHref = (id: string) =>
    `/posts/${id}${listQuery ? `?${listQuery}` : ''}`
  // Where the open post goes out: its preview, copy and wording follow it.
  const activePlatform = getPlatform(activePost?.platform)
  // Published on its platform and still there (or going out now): it can no
  // longer be rejected, matching rejectDraft on the server. One deleted from
  // its platform can.
  const activePublished =
    isOnPlatform(activePost?.publication) ||
    activePost?.publication?.status === 'publishing'
  const [isEditing, setIsEditing] = useState(false)
  // The edit buffer lives in PostTextEditor, so a keystroke there re-renders
  // the editor alone. The page only hears whether it holds unsaved edits, and
  // reaches in through the ref for the hook swap and the copy notice.
  const editorRef = useRef<PostTextEditorHandle>(null)
  const [hasUnsavedEdits, setHasUnsavedEdits] = useState(false)
  // Part of the editor's key: Regenerate and Restore replace the whole text,
  // so once they land the editor starts afresh from it. A save or hook swap
  // keeps the buffer, and so whatever else in it is not saved yet.
  const [editorResets, setEditorResets] = useState(0)
  // Content gaps applied: the preview opens in full so the change shows.
  const [gapsApplied, setGapsApplied] = useState(0)
  // Regenerate or a version switch is writing a new text. The editor stays
  // shut until it lands, since it then starts afresh: anything typed
  // meanwhile would go.
  const [textReplacing, setTextReplacing] = useState(false)
  // Another version of the text, picked in the version switcher: the preview
  // (and the editor) show it, while approving and publishing stay with the
  // version in use until it is put in use. Null shows the one in use.
  const [viewedVersion, setViewedVersion] = useState<PostVersionText | null>(null)
  // Generate from versions is open.
  const [generateOpen, setGenerateOpen] = useState(false)
  const inUseVersion = activePost.versionNumber ?? 1
  const latestVersion = Math.max(activePost.latestVersion ?? inUseVersion, inUseVersion)
  const viewingOther =
    viewedVersion !== null && viewedVersion.number !== inUseVersion
  // The post as the preview shows it: the picked version's text, with the
  // post's own media, which every version shares.
  const shownPost: PostDetail =
    viewingOther && viewedVersion
      ? {
          ...activePost,
          hook: viewedVersion.hook,
          body: viewedVersion.body,
          cta: viewedVersion.cta,
          firstComment: viewedVersion.firstComment,
          hashtags: viewedVersion.hashtags,
          payload: viewedVersion.payload,
          charCount: viewedVersion.charCount,
          skillsUsed: viewedVersion.skillsUsed
        }
      : activePost
  // On Approve, Publish and Schedule while another version is shown.
  const otherVersionTitle = viewedVersion
    ? `Showing Version ${viewedVersion.number}: use it, or go back to Version ${inUseVersion}, first`
    : undefined

  // Copy feedback
  const [copiedPost, setCopiedPost] = useState(false)
  const [copiedComment, setCopiedComment] = useState(false)
  const [copiedImage, setCopiedImage] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  // Media management state. A generation started before this page opened
  // (the reviewer left the page and came back) is still running: the page
  // starts from it, read once so its state and its outcome agree.
  const [resumedJob] = useState(currentMediaJob)
  const [isMediaLoading, setIsMediaLoading] = useState(
    () => resumedJob !== null
  )
  // The post the running media job is for. Only one job runs at a time (they
  // share the Stop button's abort controller), but its progress belongs to
  // that post alone, not to whichever post is open now.
  const [mediaPostId, setMediaPostId] = useState<string | null>(
    () => resumedJob?.postId ?? null
  )
  // Progress and Stop show on the post the media job is for; on any other post
  // the media actions just stay disabled until it finishes.
  const mediaBusyHere = isMediaLoading && mediaPostId === activePost?.id
  const [mediaLoadingText, setMediaLoadingText] = useState(
    () => resumedJob?.loadingText ?? ''
  )
  const [mediaError, setMediaError] = useState<string | null>(null)
  const [showStockInput, setShowStockInput] = useState(false)
  const [stockSearchQuery, setStockSearchQuery] = useState('')
  const [showCustomUrlInput, setShowCustomUrlInput] = useState(false)
  const [customImageUrl, setCustomImageUrl] = useState('')
  const [showPostRejection, setShowPostRejection] = useState(false)
  const [postRejectionReason, setPostRejectionReason] = useState('')
  // Approved or rejected on this page: the status strip then offers the next
  // post awaiting review.
  const [decidedHere, setDecidedHere] = useState(false)
  // The Delete dialog, and its "also delete it from the platform" choice.
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [alsoDeleteFromPlatform, setAlsoDeleteFromPlatform] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  // Remove deletes the image and every earlier version of it, so it asks first.
  const [showRemoveMediaDialog, setShowRemoveMediaDialog] = useState(false)
  const [mediaMenuOpen, setMediaMenuOpen] = useState(false)
  const [isImageZoomOpen, setIsImageZoomOpen] = useState(false)
  // A video post's video, as its panel loaded it, for the preview to play
  // where the image goes. Kept while it is the same video, so a new signed
  // link on a poll does not restart it.
  const [panelVideo, setPanelVideo] = useState<{
    postId: string
    video: PreviewVideo | null
  } | null>(null)
  const handlePreviewVideo = useCallback(
    (postId: string, video: PreviewVideo | null) => {
      setPanelVideo(prev =>
        prev?.postId === postId && sameVideo(prev.video, video)
          ? prev
          : { postId, video }
      )
    },
    []
  )
  // A post's image bytes are loaded on demand; see the loader below.
  const [imageLoadFailure, setImageLoadFailure] = useState<{
    mediaId: string
    error: string
  } | null>(null)
  const [imageLoadAttempt, setImageLoadAttempt] = useState(0)

  // Prompt-driven image generation
  const [imagePrompt, setImagePrompt] = useState('')
  const [referenceImage, setReferenceImage] = useState<string | null>(null)
  const [referenceImageName, setReferenceImageName] = useState<string | null>(
    null
  )
  const referenceInputRef = useRef<HTMLInputElement>(null)
  // What the next image is made from: the current image (enhanced, or
  // changed as asked), the post (or the reviewer's own words and reference),
  // or a product's link and description. A post made from the reviewer's
  // own photo starts on its photo: a new design would throw it away.
  const [imageSource, setImageSource] = useState<'current' | 'post' | 'product'>(
    () =>
      initialPost.media &&
      uploadedMediaOf(initialPost.payload)?.kind === 'image'
        ? 'current'
        : 'post'
  )
  // "This image": what to change; empty enhances it as it is.
  const [editPrompt, setEditPrompt] = useState('')
  // "A product": its page (or photo) link, and what it is and the picture wanted.
  const [productLink, setProductLink] = useState('')
  const [productNotes, setProductNotes] = useState('')
  // The style of the next image: the one this post's image was made in, so a
  // regeneration keeps its look, else the Brand Theme's.
  const [imageStyle, setImageStyle] = useState<ImageStyleChoice>(
    () => initialPost.media?.imageStyle ?? brand.style
  )
  // For minimal graphic design only; null is Auto.
  const [diagramType, setDiagramType] = useState<DiagramTypeChoice | null>(null)
  // The background and website on every new image: saved for the identity,
  // so the images made while drafting use them too.
  const [imagePattern, setImagePattern] = useState(brand.pattern)
  const [savedFooter, setSavedFooter] = useState(brand.footerText ?? '')
  const [footerDraft, setFooterDraft] = useState(brand.footerText ?? '')
  // The saves in order (see handleSaveImageSettings), and what the server
  // last confirmed, for a failed one to fall back to.
  const settingsSaveRef = useRef<Promise<void>>(Promise.resolve())
  const settingsSeqRef = useRef(0)
  const confirmedSettingsRef = useRef({
    pattern: brand.pattern,
    footer: brand.footerText ?? ''
  })
  const [isGenerating, setIsGenerating] = useState(() =>
    Boolean(resumedJob?.controller)
  )
  const [mediaNotice, setMediaNotice] = useState<string | null>(null)
  const generationAbortRef = useRef<AbortController | null>(
    resumedJob?.controller ?? null
  )
  // Leaving the page does not stop a generation (see ./media-jobs); a page
  // that has closed just no longer shows its outcome.
  const mountedRef = useRef(false)

  // The page is keyed by post (see ./[id]/page.tsx), so the open post never
  // changes here; another post is another page.
  const activePostId = activePost.id

  // A carousel's slides, loaded when the post has any; edited in the Slides
  // panel and shown, swipeable, in the preview.
  const [slides, setSlides] = useState<SlideView[] | null>(null)
  const [slidesLoading, setSlidesLoading] = useState(
    () => (initialPost.slideCount ?? 0) > 0
  )
  const [slideIndex, setSlideIndex] = useState(0)
  const [zoomSlide, setZoomSlide] = useState<number | null>(null)
  // The post type being switched to, while it saves.
  const [pendingMediaFormat, setPendingMediaFormat] =
    useState<MediaFormat | null>(null)
  // Carousel picked on a post with no slides yet: the Slides panel shows,
  // offering to make them, before the post is one.
  const [wantsCarousel, setWantsCarousel] = useState(false)
  // Why the post's slides could not be loaded. It has slides, so the panel
  // offers to load them again, never to make new ones over them.
  const [slidesError, setSlidesError] = useState<string | null>(null)

  /** The post's slides, or why they could not be loaded. */
  const fetchSlides = async (): Promise<SlideView[]> => {
    const res = await fetch(`/api/posts/${initialPost.id}/slides`)
    const body = (await res.json().catch(() => null)) as {
      success?: boolean
      slides?: SlideView[]
      error?: string
    } | null
    if (!res.ok || !body?.success || !body.slides) {
      throw new Error(body?.error || `The server answered ${res.status}.`)
    }
    return body.slides
  }

  const retrySlides = () => {
    setSlidesError(null)
    setSlidesLoading(true)
    void fetchSlides()
      .then(setSlides)
      .catch((err: Error) => setSlidesError(err.message))
      .finally(() => setSlidesLoading(false))
  }

  useEffect(() => {
    if ((initialPost.slideCount ?? 0) === 0) return
    let cancelled = false
    void fetchSlides()
      .then(loaded => {
        if (!cancelled) setSlides(loaded)
      })
      .catch((err: Error) => {
        console.error('Could not load the slides:', err)
        if (!cancelled) setSlidesError(err.message)
      })
      .finally(() => {
        if (!cancelled) setSlidesLoading(false)
      })
    return () => {
      cancelled = true
    }
    // Once per page: the page is keyed by post.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A media job outlives the post it started on: the user can open another
  // post while it runs. The error, notice and input resets below are the open
  // post's panel, so a job's outcome only goes there while its post is open.
  const activePostIdRef = useRef(activePostId)
  useEffect(() => {
    activePostIdRef.current = activePostId
  })
  const isPostOpen = (postId: string) => activePostIdRef.current === postId
  const reportMediaError = (postId: string, message: string) => {
    if (isPostOpen(postId)) setMediaError(message)
    else showToast({ type: 'error', title: 'Media update failed', message })
  }

  // A generation's outcome, applied on whichever page is open when it lands,
  // and once: the page that started it and a remounted one both wait on it.
  const appliedOutcomeRef = useRef<MediaJobOutcome | null>(null)
  const finishMediaJob = (outcome: MediaJobOutcome) => {
    if (appliedOutcomeRef.current === outcome) return
    appliedOutcomeRef.current = outcome
    const { postId } = outcome
    if (outcome.status === 'created') {
      setPosts(prev =>
        prev.map(p => (p.id === postId ? { ...p, media: outcome.media } : p))
      )
      // Started on another post's page: this page cannot show it.
      if (!isPostOpen(postId)) {
        showToast({
          type: 'success',
          title: 'Image ready',
          message: 'The new image is on the post it was made for.'
        })
      }
    } else if (outcome.status === 'failed') {
      reportMediaError(postId, outcome.error)
    } else if (isPostOpen(postId)) {
      setMediaNotice('Generation stopped. Edit your prompt and try again.')
    }
    generationAbortRef.current = null
    setIsGenerating(false)
    setIsMediaLoading(false)
    setMediaPostId(null)
    setMediaLoadingText('')
  }

  useEffect(() => {
    mountedRef.current = true
    const untrack = trackPostsPage()
    // A generation started before this page opened lands here when it ends,
    // even if it ended between the first render and now.
    void resumedJob?.done.then(outcome => {
      if (mountedRef.current) finishMediaJob(outcome)
    })
    return () => {
      mountedRef.current = false
      untrack()
    }
    // Once per page: the job and its outcome outlive any one render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The preview and Copy show the saved post, which is what Approve saves (the
  // preview is hidden while the editor is open). Showing unsaved edits there
  // meant copying or approving one text while another was stored.
  // Copy, like Approve, takes the saved comment, in the form the preview shows.
  // The version shown: another one when it was picked in the switcher.
  const copyableComment = toPlatformText(shownPost.firstComment, activePlatform)
  // What the format calls it: "First comment" on LinkedIn, "Reply" on X.
  const activeCommentLabel = activePost
    ? FORMATS[formatOf(activePost.formatId)].commentLabel
    : 'First comment'

  // Asks before unsaved edits are thrown away. True when it is fine to go on.
  const confirmDiscardEdits = (what: string) =>
    !hasUnsavedEdits ||
    window.confirm(
      `You have unsaved changes to this post. ${what} will discard them. Continue?`
    )

  // Closing or reloading the tab, and following a link to another page, would
  // drop the edits without a word.
  useEffect(() => {
    if (!hasUnsavedEdits) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    const onLinkClick = (event: MouseEvent) => {
      const link = (event.target as HTMLElement | null)?.closest?.('a[href]')
      if (!(link instanceof HTMLAnchorElement)) return
      if (link.target === '_blank' || event.metaKey || event.ctrlKey) return
      const url = new URL(link.href, window.location.href)
      if (url.origin !== window.location.origin) return
      if (url.pathname === window.location.pathname) return
      if (
        !window.confirm(
          'You have unsaved changes to this post. Leave this page and discard them?'
        )
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onLinkClick, true)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('click', onLinkClick, true)
    }
  }, [hasUnsavedEdits])

  // The file input's own value is DOM state, so it is cleared after render.
  useEffect(() => {
    if (referenceInputRef.current) referenceInputRef.current.value = ''
  }, [activePostId])

  // The page ships media metadata without the image bytes; load them for the
  // post being viewed. Only a successful load is kept: a failure is recorded
  // separately (the media record still exists, so it is not "Text only") and
  // is retried when the post is reopened or Retry is pressed.
  const activeMediaId = activePost?.media?.id
  const activeMediaHasImage = Boolean(activePost?.media?.imageUrl)
  const activeImageLoadError =
    activeMediaId && imageLoadFailure?.mediaId === activeMediaId
      ? imageLoadFailure.error
      : null
  const isActiveImageLoading =
    Boolean(activeMediaId) && !activeMediaHasImage && !activeImageLoadError

  useEffect(() => {
    if (!activeMediaId || activeMediaHasImage) return

    let cancelled = false
    // A GET, not a Server Action: the browser runs actions one at a time, so
    // the image would wait behind an approve or an edit made just before.
    void fetch(`/api/media/${activeMediaId}`)
      .then(
        async (
          response
        ): Promise<
          | { success: true; imageUrl: string }
          | { success: false; error: string }
        > => {
          const body = await response.json().catch(() => null)
          return body?.success && typeof body.imageUrl === 'string'
            ? { success: true, imageUrl: body.imageUrl }
            : { success: false, error: body?.error || 'Failed to load image' }
        }
      )
      .catch((err: any) => ({
        success: false as const,
        error: err?.message || 'Failed to load image'
      }))
      .then(res => {
        if (res.success) {
          // Keyed by media id, so a load that finishes after the reviewer moved
          // on still fills in the right post, and never a replaced image.
          setPosts(prev =>
            prev.map(p =>
              p.media && p.media.id === activeMediaId && !p.media.imageUrl
                ? { ...p, media: { ...p.media, imageUrl: res.imageUrl } }
                : p
            )
          )
        } else if (!cancelled) {
          setImageLoadFailure({ mediaId: activeMediaId, error: res.error })
        }
      })

    return () => {
      cancelled = true
    }
  }, [activeMediaId, activeMediaHasImage, imageLoadAttempt])

  const retryImageLoad = () => {
    setImageLoadFailure(null)
    setImageLoadAttempt(n => n + 1)
  }

  // Diagram type, background and website sit behind "Image options".
  const [showAdvancedMedia, setShowAdvancedMedia] = useState(false)

  const clearReferenceImage = () => {
    setReferenceImage(null)
    setReferenceImageName(null)
    if (referenceInputRef.current) referenceInputRef.current.value = ''
  }

  const loadReferenceImage = (file: File) => {
    const fileError = validateReferenceFile(file)
    if (fileError) {
      setMediaError(fileError)
      return
    }

    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = String(reader.result)
      // The MIME type only says what the file claims to be; decoding proves it is
      // a real image and tells us whether it is large enough to guide an HD edit.
      // `window.Image` because `Image` in this module is next/image.
      const probe = new window.Image()
      probe.onload = () => {
        const sizeError = validateReferenceDimensions(
          probe.naturalWidth,
          probe.naturalHeight
        )
        if (sizeError) {
          setMediaError(sizeError)
          return
        }
        setReferenceImage(dataUrl)
        setReferenceImageName(file.name || 'Pasted image')
        setMediaError(null)
      }
      probe.onerror = () =>
        setMediaError('That image could not be read — the file may be corrupt.')
      probe.src = dataUrl
    }
    reader.onerror = () => setMediaError('Could not read that image file.')
    reader.readAsDataURL(file)
  }

  const clearPromptAndReference = () => {
    setImagePrompt('')
    clearReferenceImage()
    setMediaError(null)
  }

  const handleReferencePaste = (
    e: React.ClipboardEvent<HTMLTextAreaElement>
  ) => {
    const image = Array.from(e.clipboardData.files).find(f =>
      f.type.startsWith('image/')
    )
    if (image) {
      e.preventDefault()
      loadReferenceImage(image)
    }
  }

  // Every generation goes through the media route, so the Stop button can
  // end it, and runs as a job, so leaving the page does not.
  const startMediaRequest = async (
    postId: string,
    loadingText: string,
    payload: Record<string, unknown>
  ) => {
    const controller = new AbortController()
    generationAbortRef.current = controller
    setIsMediaLoading(true)
    setMediaPostId(postId)
    setIsGenerating(true)
    setMediaLoadingText(loadingText)
    setMediaError(null)
    setMediaNotice(null)
    setMediaMenuOpen(false)

    // A website or background changed just before is saved first, so the
    // new image already has it.
    const settingsSaved = settingsSaveRef.current
    const body = JSON.stringify(payload)
    const job = startMediaJob(
      { postId, loadingText, controller },
      async (): Promise<MediaJobOutcome> => {
        try {
          await settingsSaved
          const response = await fetch(`/api/posts/${postId}/media`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
            signal: controller.signal
          })
          const res = await response.json().catch(() => null)
          return response.ok && res?.success && res.media
            ? { postId, status: 'created', media: res.media }
            : {
                postId,
                status: 'failed',
                error:
                  res?.error ||
                  `Image generation failed (HTTP ${response.status}).`
              }
        } catch (err: any) {
          if (controller.signal.aborted) return { postId, status: 'stopped' }
          return {
            postId,
            status: 'failed',
            error: err?.message
              ? `Could not reach the server: ${err.message}`
              : 'Could not reach the server. Check your connection and try again.'
          }
        }
      }
    )
    const outcome = await job.done
    if (mountedRef.current) finishMediaJob(outcome)
  }

  const handleGenerateFromPrompt = async () => {
    if (!activePost || isMediaLoading) return

    // A reference image is enough on its own, so words are optional. Either
    // way only what was typed and attached is used, never the post.
    const guidedByReference = Boolean(referenceImage)
    const promptProblem =
      guidedByReference && !imagePrompt.trim()
        ? null
        : validateImagePrompt(imagePrompt)
    if (promptProblem) {
      setMediaError(promptProblem)
      return
    }

    await startMediaRequest(
      activePost.id,
      guidedByReference
        ? `Generating a new image from your reference${imagePrompt.trim() ? ' and description' : ''}, sized for ${activePlatform.name}...`
        : `Generating your image in HD, sized for ${activePlatform.name}...`,
      {
        prompt: imagePrompt.trim(),
        // The default look of an image from a prompt alone; a reference
        // brings its own.
        style: imageStyle,
        referenceImages: referenceImage ? [referenceImage] : undefined
      }
    )
  }

  // "This image": the current image as it was before its logo went on,
  // changed as asked, or with nothing typed enhanced as it is. Its look is
  // its own, so no style is sent.
  const handleEditCurrentImage = async () => {
    const mediaId = activePost?.media?.id
    if (!activePost || !mediaId || isMediaLoading) return
    const instruction = editPrompt.trim()
    const promptProblem = instruction ? validateImagePrompt(instruction) : null
    if (promptProblem) {
      setMediaError(promptProblem)
      return
    }
    await startMediaRequest(
      activePost.id,
      instruction
        ? `Editing your image as asked, sized for ${activePlatform.name}, then checking its lettering. This takes about a minute.`
        : `Enhancing your image (light, colour and detail), sized for ${activePlatform.name}, then checking its lettering. This takes about a minute.`,
      { prompt: instruction, referenceMediaId: mediaId }
    )
  }

  // "A product": its page is read on the server for its name, details and
  // photos, so the image shows the real product; the description says what
  // it is and the picture wanted.
  const handleGenerateProductImage = async () => {
    if (!activePost || isMediaLoading) return
    const link = productLink.trim()
    const notes = productNotes.trim()
    const problem =
      validateProductLink(link) ??
      (!link && !notes
        ? 'Paste the product’s link or describe the product.'
        : notes
          ? validateImagePrompt(notes)
          : null)
    if (problem) {
      setMediaError(problem)
      return
    }
    await startMediaRequest(
      activePost.id,
      link
        ? `Reading the product page, then making an image of the product sized for ${activePlatform.name}. This takes about a minute.`
        : `Making an image of your product, sized for ${activePlatform.name}. This takes about a minute.`,
      {
        prompt: notes,
        style: imageStyle,
        product: link ? { link } : {}
      }
    )
  }

  // Aborting the fetch closes the request, which cancels generation server-side.
  const handleStopGeneration = () => {
    generationAbortRef.current?.abort()
  }

  // The server reads the saved post, writes an image brief from its text and
  // generates from that. A typed prompt is passed along as direction only.
  const handleGenerateFromPost = async () => {
    if (!activePost || isMediaLoading) return
    await startMediaRequest(
      activePost.id,
      imageStyle === 'minimal_graphic'
        ? `Designing a minimal graphic from the post, sized for ${activePlatform.name}. This takes about a minute.`
        : imageStyle === LIKE_MY_POSTS
          ? `Designing an image like your own posts, sized for ${activePlatform.name}, then checking its words and details. This takes about a minute.`
          : `Designing a ${imageStyleLabel(imageStyle).toLowerCase()} visual from the post, sized for ${activePlatform.name}, then checking the picture for stray lettering and artefacts. This takes about a minute.`,
      {
        fromPost: true,
        prompt: imagePrompt.trim(),
        style: imageStyle,
        visualType:
          imageStyle === 'minimal_graphic' ? (diagramType ?? undefined) : undefined
      }
    )
  }

  // Shown as chosen at once. Saves run one after another, so the last one
  // wins; a failed one puts back what the server last confirmed, unless a
  // later save has already replaced it.
  const handleSaveImageSettings = (next: {
    pattern: BackgroundPattern
    footer: string
  }) => {
    setImagePattern(next.pattern)
    setSavedFooter(next.footer)
    const seq = ++settingsSeqRef.current
    const save = settingsSaveRef.current.then(async () => {
      const res = await saveImageSettings({
        backgroundPattern: next.pattern,
        footerText: next.footer || null
      }).catch((err: any) => ({
        success: false as const,
        error: err?.message || 'Could not save the image settings.'
      }))
      if (res.success) {
        confirmedSettingsRef.current = next
      } else {
        if (seq === settingsSeqRef.current) {
          setImagePattern(confirmedSettingsRef.current.pattern)
          setSavedFooter(confirmedSettingsRef.current.footer)
        }
        showToast({
          type: 'error',
          title: 'Image settings not saved',
          message: res.error
        })
      }
    })
    settingsSaveRef.current = save
    return save
  }

  const handleDownloadMedia = async () => {
    const imageUrl = activePost?.media?.imageUrl
    if (!imageUrl) return

    const extension =
      imageUrl.startsWith('data:') && imageUrl.includes('/')
        ? imageUrl.slice(imageUrl.indexOf('/') + 1, imageUrl.indexOf(';')) ||
          'png'
        : 'png'
    const fileName = `${activePlatform.id}-visual-v${activePost?.media?.version || 1}.${extension}`

    let objectUrl: string | null = null
    try {
      let href = imageUrl
      if (!imageUrl.startsWith('data:')) {
        const res = await fetch(imageUrl)
        if (!res.ok) throw new Error(`Image responded with ${res.status}`)
        objectUrl = URL.createObjectURL(await res.blob())
        href = objectUrl
      }

      const link = document.createElement('a')
      link.href = href
      link.download = fileName
      document.body.appendChild(link)
      link.click()
      link.remove()
    } catch {
      // Remote hosts can block cross-origin reads; open the asset so it can be saved manually.
      window.open(imageUrl, '_blank', 'noopener,noreferrer')
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }

  const handleSearchStockMedia = async () => {
    if (!activePost || isMediaLoading) return
    const queryProblem = validateStockQuery(stockSearchQuery)
    if (queryProblem) {
      setMediaError(queryProblem)
      return
    }
    const postId = activePost.id
    setIsMediaLoading(true)
    setMediaPostId(postId)
    setMediaLoadingText('Searching royalty-free stock imagery...')
    setMediaError(null)

    try {
      markDataChanged()
      const res = await regeneratePostMediaAction(postId, {
        mode: 'stock',
        customPrompt: stockSearchQuery.trim() || undefined
      })
      if (res.success && res.media) {
        setPosts(prev =>
          prev.map(p => (p.id === postId ? { ...p, media: res.media } : p))
        )
        if (isPostOpen(postId)) {
          setShowStockInput(false)
          setStockSearchQuery('')
        }
      } else {
        reportMediaError(postId, res.error || 'Failed to search stock visual')
      }
    } catch (err: any) {
      reportMediaError(postId, err?.message || 'Failed to search stock visual')
    } finally {
      setIsMediaLoading(false)
      setMediaPostId(null)
      setMediaLoadingText('')
    }
  }

  const handleApplyCustomUrl = async () => {
    if (!activePost || isMediaLoading) return
    const url = customImageUrl.trim()
    const urlProblem = validateImageUrl(url)
    if (urlProblem) {
      setMediaError(urlProblem)
      return
    }

    const postId = activePost.id
    setIsMediaLoading(true)
    setMediaPostId(postId)
    setMediaLoadingText('Attaching custom image...')
    setMediaError(null)

    try {
      markDataChanged()
      const res = await updatePostMediaAction(postId, {
        mode: 'stock',
        imageUrl: url,
        altText: `Custom visual for: ${activePost.hook.slice(0, 50)}`
      })

      if (res.success && res.media) {
        setPosts(prev =>
          prev.map(p => (p.id === postId ? { ...p, media: res.media } : p))
        )
        if (isPostOpen(postId)) {
          setShowCustomUrlInput(false)
          setCustomImageUrl('')
        }
      } else {
        reportMediaError(postId, res.error || 'Failed to update image URL')
      }
    } catch (err: any) {
      reportMediaError(postId, err?.message || 'Failed to update image URL')
    } finally {
      setIsMediaLoading(false)
      setMediaPostId(null)
      setMediaLoadingText('')
    }
  }

  /**
   * Deletes the post's image, every version of it, for good. Only from the
   * Remove dialog: "Text only" sets the image aside instead (see
   * handleMediaFormatChange).
   */
  const handleRemoveMedia = async () => {
    if (!activePost) return
    const postId = activePost.id
    setIsMediaLoading(true)
    setMediaPostId(postId)
    setMediaLoadingText('Removing image...')
    setMediaError(null)
    setMediaMenuOpen(false)

    try {
      markDataChanged()
      const res = await removePostMediaAction(postId)
      if (res.success) {
        setPosts(prev =>
          prev.map(p => (p.id === postId ? { ...p, media: null } : p))
        )
      } else {
        reportMediaError(postId, res.error || 'Failed to remove media')
      }
    } catch (err: any) {
      reportMediaError(postId, err?.message || 'Failed to remove media')
    } finally {
      setIsMediaLoading(false)
      setMediaPostId(null)
      setMediaLoadingText('')
      setShowRemoveMediaDialog(false)
    }
  }

  const handleSwapHook = async (newHook: string) => {
    if (!activePost) return
    // The buffer takes the swap too, so it does not read as an unsaved edit.
    // This post's editor: if another post opens meanwhile, it has its own.
    const editor = editorRef.current
    const previousHook = editor?.draft.hook ?? ''
    // Unsaved edits to the body and comment stay in the editor; only an
    // unsaved edit to the hook itself is replaced, so that one is asked about.
    if (
      editor &&
      previousHook !== (activePost.hook || '') &&
      !window.confirm(
        'You have an unsaved edit to the hook. Swapping in this one will discard it. Continue?'
      )
    ) {
      return
    }
    editor?.setHook(newHook)
    setIsSaving(true)
    try {
      markDataChanged()
      const res = await updateDraft(activePost.id, { hook: newHook })
      if (!res.success) throw new Error(res.error)
      setPosts(prev =>
        prev.map(p =>
          p.id === activePost.id
            ? {
                ...p,
                hook: newHook,
                charCount: res.charCount ?? p.charCount,
                lintFindings: res.lintFindings ?? p.lintFindings,
                // Saved as a new version, now in use.
                ...versionsAfterSave(p, res.versionNumber)
              }
            : p
        )
      )
    } catch (err: any) {
      // Undo the swap unless the hook has been edited meanwhile.
      editor?.setHook(current => (current === newHook ? previousHook : current))
      showToast({
        type: 'error',
        title: 'Hook not saved',
        message: err?.message || 'Failed to update draft'
      })
    } finally {
      setIsSaving(false)
    }
  }

  // Another text in use (regenerate, a version switch, an edit of an earlier
  // version). Its image is unchanged, so the one already loaded is kept. The
  // editor starts afresh from it: any unsaved edits were agreed to be
  // discarded before it began. The preview goes back to the version in use.
  const replacePostText = (updated: PostDetail) => {
    setPosts(prev =>
      prev.map(p =>
        p.id === updated.id
          ? { ...updated, media: p.media, mediaFailure: p.mediaFailure }
          : p
      )
    )
    setViewedVersion(null)
    setEditorResets(n => n + 1)
  }

  // A content-gap suggestion was saved as a new version, now in use: the
  // page and the editor take the saved text.
  const handleGapApplied = (applied: AppliedPostGap) => {
    setPosts(prev =>
      prev.map(p =>
        p.id === activePost?.id
          ? {
              ...p,
              hook: applied.hook,
              body: applied.body,
              firstComment: applied.firstComment,
              charCount: applied.charCount,
              lintFindings: applied.lintFindings,
              ...versionsAfterSave(p, applied.versionNumber)
            }
          : p
      )
    )
    setEditorResets(n => n + 1)
    setGapsApplied(n => n + 1)
    showToast({
      type: 'success',
      title: 'Suggestion applied',
      message: `Changed in the ${
        applied.field === 'hook'
          ? 'opening'
          : applied.field === 'first_comment'
            ? 'first comment'
            : 'text'
      }. Saved as Version ${applied.versionNumber}; the earlier version stays in the version list.`
    })
  }

  const handleSaveEdits = async (draft: PostDraft) => {
    if (!activePost) return
    // Edits to an earlier version, picked in the switcher, are made from it.
    const baseVersion = viewingOther ? viewedVersion?.number : undefined
    setIsSaving(true)
    try {
      markDataChanged()
      const res = await updateDraft(
        activePost.id,
        {
          hook: draft.hook,
          body: draft.body,
          firstComment: draft.firstComment,
          ...(draft.caption !== undefined ? { caption: draft.caption } : {}),
          ...(draft.title !== undefined ? { title: draft.title } : {})
        },
        baseVersion
      )
      if (!res.success) throw new Error(res.error)
      // What the save tidied in the text, said so the change is no surprise.
      const tidyNote = [
        res.tidied.hashtagsFromText
          ? "The hashtags at the end of the text were added to the post's hashtags."
          : null,
        res.tidied.repeatsRemoved ? 'Text that was there twice is there once now.' : null
      ]
        .filter(Boolean)
        .join(' ')
      if (res.post) {
        // Another version is now in use, so the post went back to review.
        replacePostText(res.post)
        setIsEditing(false)
        showToast({
          type: 'success',
          title:
            res.versionNumber === baseVersion
              ? `Version ${res.versionNumber} in use`
              : `Saved as Version ${res.versionNumber}`,
          message: ['It is in use now. Approve it again once it reads right.', tidyNote]
            .filter(Boolean)
            .join(' ')
        })
        return
      }
      const before = activePost.versionNumber ?? 1
      setPosts(prev =>
        prev.map(p =>
          p.id === activePost.id
            ? {
                ...p,
                hook: draft.hook,
                // As stored: the save may have tidied the body (tidyPostText).
                body: res.stored.body,
                cta: res.stored.cta,
                hashtags: res.stored.hashtags,
                firstComment: draft.firstComment,
                ...(draft.caption !== undefined || draft.title !== undefined
                  ? {
                      payload: {
                        ...(p.payload ?? {}),
                        ...(draft.caption !== undefined
                          ? { caption: draft.caption }
                          : {}),
                        ...(draft.title !== undefined
                          ? { title: draft.title }
                          : {})
                      }
                    }
                  : {}),
                // From the save: counted and checked on the text as stored.
                charCount: res.charCount ?? p.charCount,
                lintFindings: res.lintFindings ?? p.lintFindings,
                // Saved as a new version, now in use.
                ...versionsAfterSave(p, res.versionNumber)
              }
            : p
        )
      )
      // A tidied body differs from the editor's: it starts again from the
      // saved text, so it holds no "unsaved" edits that were only tidied.
      if (res.stored.body !== draft.body) setEditorResets(n => n + 1)
      setIsEditing(false)
      if (res.versionNumber !== before) {
        showToast({
          type: 'success',
          title: `Saved as Version ${res.versionNumber}`,
          message: [`Version ${before} stays in the version list.`, tidyNote]
            .filter(Boolean)
            .join(' ')
        })
      } else if (tidyNote) {
        showToast({ type: 'success', title: 'Saved', message: tidyNote })
      }
    } catch (err: any) {
      // The editor stays open with the edits, so nothing typed is lost.
      showToast({
        type: 'error',
        title: 'Changes not saved',
        message: err?.message || 'Failed to update draft'
      })
    } finally {
      setIsSaving(false)
    }
  }

  const copyTextToClipboard = async (text: string): Promise<boolean> => {
    // 1. Try modern clipboard API (HTTPS or localhost)
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch (e) {
        console.warn('navigator.clipboard.writeText failed, using fallback:', e)
      }
    }

    // 2. Fallback using temporary textarea (HTTP / LAN IP / permissions restricted)
    if (typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea')
        textarea.value = text
        textarea.setAttribute('readonly', '')
        textarea.style.position = 'fixed'
        textarea.style.left = '-9999px'
        textarea.style.top = '-9999px'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        textarea.focus()
        textarea.select()
        const successful = document.execCommand('copy')
        document.body.removeChild(textarea)
        if (successful) return true
      } catch (err) {
        console.error('execCommand copy fallback failed:', err)
      }
    }

    return false
  }

  const handleCopyPost = async () => {
    if (!activePost) return
    // Always a saved text: the version in use is the text Approve stores, so
    // what is copied is what is approved, unless the preview shows another
    // version, which is then what is copied. Edits not saved yet are not part
    // of either. It is the text the preview shows, with the hook in Unicode
    // bold; the first comment has its own button, since it is pasted after
    // publishing.
    const format = formatOf(activePost.formatId)
    // LinkedIn copies as its platform formats it (a bold hook); every other
    // format as plain text in its own shape.
    const success = await copyTextToClipboard(
      format === 'linkedin.post'
        ? platformPostText(shownPost, activePlatform)
        : copyText(format, shownPost)
    )
    if (success) {
      setCopiedPost(true)
      showToast({
        type: 'success',
        title: viewingOther ? `Version ${viewedVersion?.number} copied` : 'Post Copied!',
        message: viewingOther
          ? `Version ${inUseVersion} is still the one in use.`
          : hasUnsavedEdits
          ? 'Copied the saved post. Your unsaved edits are not included; save them to copy them.'
          : format === 'linkedin.post'
            ? `Post copied${activePlatform.unicodeBoldHook ? ' with a bold hook' : ''}, ready to paste into ${activePlatform.name}.`
            : FORMATS[format].structure === 'thread'
              ? 'Thread copied. Paste each post, separated by the "---" lines, in order.'
              : FORMATS[format].structure === 'script'
                ? 'Script and caption copied.'
                : `Copied, ready to paste into ${PLATFORMS[FORMATS[format].platform].label}.`
      })
      setTimeout(() => setCopiedPost(false), 2500)
    } else {
      showToast({
        type: 'error',
        title: 'Copy Failed',
        message: 'Could not write to clipboard. Please select text manually.'
      })
    }
  }

  const handleCopyComment = async () => {
    if (!copyableComment) return
    const success = await copyTextToClipboard(copyableComment)
    if (success) {
      const savedComment = shownPost.firstComment || ''
      const draftComment = editorRef.current?.draft.firstComment ?? savedComment
      setCopiedComment(true)
      showToast({
        type: 'success',
        title: 'Comment Copied!',
        message:
          draftComment !== savedComment
            ? 'Copied the saved comment. Your unsaved edits are not included; save them to copy them.'
            : `${activeCommentLabel} copied, ready to paste under the published post.`
      })
      setTimeout(() => setCopiedComment(false), 2500)
    } else {
      showToast({
        type: 'error',
        title: 'Copy Failed',
        message: 'Could not write comment to clipboard.'
      })
    }
  }

  const handleCopyImage = async () => {
    const imageUrl = activePost?.media?.imageUrl
    if (!imageUrl) return

    try {
      let blob: Blob
      if (imageUrl.startsWith('data:')) {
        try {
          const res = await fetch(imageUrl)
          blob = await res.blob()
        } catch {
          const parts = imageUrl.split(',')
          const header = parts[0] || ''
          const base64Data = parts[1] || ''
          const mime = header.match(/:(.*?);/)?.[1] || 'image/png'
          const bstr = atob(base64Data)
          let n = bstr.length
          const u8arr = new Uint8Array(n)
          while (n--) {
            u8arr[n] = bstr.charCodeAt(n)
          }
          blob = new Blob([u8arr], { type: mime })
        }
      } else {
        const res = await fetch(imageUrl)
        blob = await res.blob()
      }

      // ClipboardItem requires PNG format
      let pngBlob = blob
      if (blob.type !== 'image/png') {
        const img = new window.Image()
        img.crossOrigin = 'anonymous'
        await new Promise((resolve, reject) => {
          img.onload = resolve
          img.onerror = reject
          img.src = imageUrl
        })
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth || img.width
        canvas.height = img.naturalHeight || img.height
        const ctx = canvas.getContext('2d')
        ctx?.drawImage(img, 0, 0)
        pngBlob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            b => (b ? resolve(b) : reject(new Error('Canvas toBlob failed'))),
            'image/png'
          )
        })
      }

      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof ClipboardItem !== 'undefined' &&
        typeof navigator.clipboard.write === 'function'
      ) {
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': pngBlob })
        ])
        setCopiedImage(true)
        showToast({
          type: 'success',
          title: 'Image Copied!',
          message: `Image copied to clipboard! You can paste (Ctrl+V) directly into ${activePlatform.name}.`
        })
        setTimeout(() => setCopiedImage(false), 2500)
        return
      }

      // Browser doesn't support direct image clipboard write: download image instead
      await handleDownloadMedia()
      showToast({
        type: 'info',
        title: 'Image Downloaded',
        message:
          'Clipboard image copy is unsupported in this browser. Image downloaded instead.'
      })
    } catch (err) {
      console.warn(
        'Failed to copy image to clipboard, downloading instead:',
        err
      )
      await handleDownloadMedia()
      showToast({
        type: 'info',
        title: 'Image Downloaded',
        message:
          'Direct clipboard image copy unavailable. Image downloaded so you can attach it.'
      })
    }
  }

  /**
   * Approving or rejecting keeps the post open with its new status. Rejecting
   * also cancels its scheduled publication (rejectDraft does that on the
   * server), so it shows here as cancelled too.
   */
  const refreshAfterStatusChange = (id: string, status: string) => {
    setPosts(list =>
      list.map(p => {
        if (p.id !== id) return p
        const publication =
          status === 'rejected' && p.publication?.status === 'scheduled'
            ? {
                ...p.publication,
                status: 'cancelled' as const,
                error: 'Cancelled because the post was rejected.',
                errorCode: 'not_approved' as const
              }
            : p.publication
        return { ...p, status, publication }
      })
    )
  }

  // Regenerate or Restore is writing a new text. Server Actions run one at a
  // time, so an Approve or Reject sent now would land after it, on text the
  // reviewer has not seen. The buttons are disabled; this covers the A key.
  const blockedByTextReplacing = (what: 'approving' | 'rejecting') => {
    if (!textReplacing) return false
    showToast({
      type: 'error',
      title: 'A new version is on its way',
      message: `Read it once it is in before ${what} this post.`
    })
    return true
  }

  // The preview shows a version that is not in use. Approve and Publish act
  // on the one in use, which is not on screen, so they wait.
  const blockedByOtherVersion = (what: 'approving' | 'publishing') => {
    if (!viewingOther || !viewedVersion) return false
    showToast({
      type: 'error',
      title: `Showing Version ${viewedVersion.number}`,
      message: `Use it, or go back to Version ${inUseVersion}, before ${what} this post.`
    })
    return true
  }

  const handleApprove = async () => {
    if (!activePost || activePost.status === 'approved') return
    if (blockedByTextReplacing('approving')) return
    if (blockedByOtherVersion('approving')) return
    if (hasUnsavedEdits) {
      showToast({
        type: 'error',
        title: 'Unsaved changes',
        message:
          'Save or cancel your edits before approving this post. Use Edit text to reopen them.'
      })
      return
    }
    const approvedId = activePost.id
    setIsSaving(true)
    try {
      markDataChanged()
      const res = await approveDraft(approvedId)
      if (!res.success) throw new Error(res.error)
      refreshAfterStatusChange(approvedId, 'approved')
      setDecidedHere(true)
      showToast({
        type: 'success',
        title: 'Post approved'
      })
    } catch (err: any) {
      showToast({
        type: 'error',
        title: 'Post not approved',
        message: err?.message || 'Failed to approve draft'
      })
    } finally {
      setIsSaving(false)
    }
  }

  const cancelPostRejection = () => {
    setShowPostRejection(false)
    setPostRejectionReason('')
  }

  const handleReject = async (reason?: string) => {
    if (!activePost || activePublished || activePost.status === 'rejected')
      return
    if (blockedByTextReplacing('rejecting')) return
    if (!confirmDiscardEdits('Rejecting this post')) return
    const rejectedId = activePost.id

    setIsSaving(true)
    try {
      markDataChanged()
      const res = await rejectDraft(rejectedId, reason?.trim() || undefined)
      if (!res.success) throw new Error(res.error)
      refreshAfterStatusChange(rejectedId, 'rejected')
      setDecidedHere(true)
      // Closed only once it worked: a failure keeps the reason to try again.
      cancelPostRejection()
      showToast({
        type: 'success',
        title: 'Post rejected',
        message: reason?.trim()
          ? 'Your reason was saved to shape future drafts.'
          : undefined
      })
    } catch (err: any) {
      showToast({
        type: 'error',
        title: 'Post not rejected',
        message: err?.message || 'Failed to reject draft'
      })
    } finally {
      setIsSaving(false)
    }
  }

  /**
   * Hiding takes the post out of the posts list (Filters → Hidden posts shows it);
   * it stays open here, marked Hidden, with Unhide in its place.
   */
  const handleToggleHidden = async () => {
    if (!activePost) return
    const id = activePost.id
    const hide = !activePost.hiddenAt
    setIsSaving(true)
    try {
      markDataChanged()
      const res = await setDraftHidden(id, hide)
      if (!res.success) throw new Error(res.error)
      setPosts(list =>
        list.map(p => (p.id === id ? { ...p, hiddenAt: res.hiddenAt } : p))
      )
      showToast({
        type: 'success',
        title: hide ? 'Post hidden' : 'Post unhidden',
        message: hide
          ? 'It no longer shows in the posts list. Turn on Hidden posts in Filters to see it.'
          : 'It shows in the posts list again.'
      })
    } catch (err: any) {
      showToast({
        type: 'error',
        title: hide ? 'Post not hidden' : 'Post not unhidden',
        message: err?.message || 'Failed to update the post'
      })
    } finally {
      setIsSaving(false)
    }
  }

  // Published and still on its platform, whose API can delete it: the Delete
  // dialog offers to remove it there too.
  const canDeleteFromPlatform =
    activePost?.publication?.status === 'published' &&
    !activePost.publication.deletedAt &&
    activePost.publication.canDelete

  const openDeleteDialog = () => {
    if (!confirmDiscardEdits('Deleting this post')) return
    setAlsoDeleteFromPlatform(false)
    setShowDeleteDialog(true)
  }

  // A deleted post has no page: the list opens instead.
  const handleDelete = async () => {
    if (!activePost) return
    const id = activePost.id
    const alsoFromPlatform = canDeleteFromPlatform && alsoDeleteFromPlatform
    setIsDeleting(true)
    try {
      markDataChanged()
      const res = await deleteDraft(id, { alsoFromPlatform })
      if (!res.success) throw new Error(res.error)
      showToast({
        type: 'success',
        title: 'Post deleted',
        message: res.deletedFromPlatform
          ? `It was deleted from ${activePlatform.name} too.`
          : undefined
      })
      router.push(back.href)
    } catch (err: any) {
      // The dialog stays open, so the platform choice can be changed.
      showToast({
        type: 'error',
        title: 'Post not deleted',
        message: err?.message || 'Failed to delete the post'
      })
      // It may have left the platform before the rest failed.
      if (alsoFromPlatform) {
        const publication = await getPostPublication(id).catch(() => null)
        if (publication) {
          setPosts(list =>
            list.map(p => (p.id === id ? { ...p, publication } : p))
          )
        }
      }
      setIsDeleting(false)
    }
  }

  // Decision shortcuts (A approve, R reject, C copy). Declared after the
  // handlers they call; an Effect Event, so the listener is added once.
  const onDecisionKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target as HTMLElement | null
    const tag = target?.tagName
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      target?.isContentEditable
    ) {
      return
    }
    if (!activePost || isSaving) return

    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
    if (key === 'a') {
      event.preventDefault()
      void handleApprove()
    } else if (key === 'r') {
      // A rejected post has no Reject button; R would reject it again and
      // store a second feedback row.
      if (activePost.status === 'rejected' || activePublished) return
      event.preventDefault()
      if (blockedByTextReplacing('rejecting')) return
      setShowPostRejection(true)
    } else if (key === 'c') {
      event.preventDefault()
      void handleCopyPost()
    } else if (event.key === 'Escape' && showPostRejection) {
      cancelPostRejection()
    }
  })
  useEffect(() => {
    window.addEventListener('keydown', onDecisionKeyDown)
    return () => window.removeEventListener('keydown', onDecisionKeyDown)
  }, [])

  const authorInitials = activePost?.accountName
    ? initialsOf(activePost.accountName)
    : 'IN'

  // Offered beside the hook in the preview: the AI's own opening first, so a
  // swap can always be undone, then the alternates. Duplicates are dropped.
  const hookOptions = [
    ...(activePost?.originalHook
      ? [{ label: 'Original', content: activePost.originalHook }]
      : []),
    ...(activePost?.variants || [])
      .filter(v => v.variantType === 'hook')
      .map((v, i) => ({ label: `Alternate ${i + 1}`, content: v.content }))
  ].filter(
    (option, i, all) =>
      all.findIndex(o => o.content.trim() === option.content.trim()) === i
  )

  // Buttons stay disabled until their input is valid; messages only appear once the
  // user has typed something, so an untouched field is not shown as an error.
  const promptError = validateImagePrompt(imagePrompt)
  const showPromptError = imagePrompt.trim().length > 0 && promptError !== null
  // With nothing typed and no reference, the main button designs an image
  // from the post text (a new concept each time). Anything typed or attached
  // is used on its own instead, without the post.
  const regenerateFromPost = !imagePrompt.trim() && !referenceImage
  // An uploaded reference is enough by itself, so a prompt is optional. It
  // does not read the post, so unsaved edits do not hold it up.
  const guidedByReference = Boolean(referenceImage)
  // "This image" needs an image to change; without one the post is the source.
  const madeFrom =
    imageSource === 'current' && !activePost.media?.id ? 'post' : imageSource
  // An edit keeps its image's look and a reference brings its own.
  const styleLocked = madeFrom === 'post' && Boolean(referenceImage)
  // "This image": an instruction is optional (none enhances the image).
  const editPromptError = editPrompt.trim() ? validateImagePrompt(editPrompt) : null
  // "A product": a link, a description, or both.
  const productLinkError = validateProductLink(productLink)
  const productNotesError = productNotes.trim()
    ? validateImagePrompt(productNotes)
    : null
  const productMissing = !productLink.trim() && !productNotes.trim()
  const mainButtonBlocked =
    madeFrom === 'current'
      ? editPromptError !== null
      : madeFrom === 'product'
        ? productMissing || productLinkError !== null || productNotesError !== null
        : regenerateFromPost
          ? isEditing
          : guidedByReference
            ? showPromptError
            : promptError !== null
  // What the main button does, for its click and for Enter in the boxes.
  const runMainImageAction = () =>
    madeFrom === 'current'
      ? handleEditCurrentImage()
      : madeFrom === 'product'
        ? handleGenerateProductImage()
        : regenerateFromPost
          ? handleGenerateFromPost()
          : handleGenerateFromPrompt()
  const mainImageLabel =
    madeFrom === 'current'
      ? editPrompt.trim()
        ? 'Apply changes'
        : 'Enhance image'
      : madeFrom === 'product'
        ? 'Create product image'
        : activePost.media?.imageUrl
          ? 'Regenerate image'
          : 'Generate image'
  const stockQueryError = validateStockQuery(stockSearchQuery)
  const customUrlError = validateImageUrl(customImageUrl)

  // Relevance is scored against the post thesis, which only makes sense for media
  // the pipeline derived itself. An image the reviewer asked for, searched for or
  // supplied was never scored, so it gets a badge saying so instead of a verdict.
  const isUserPromptedMedia = isReviewerChosenSource(activePost?.media?.source)
  // An image from the reviewer's words says which kind: an edit of the
  // image before it, a product's image, or one made from a prompt.
  const reviewerMediaLabel =
    activePost?.media?.source === 'user_prompt' && activePost.media.workflow === 'edit'
      ? 'Your edit'
      : activePost?.media?.source === 'user_prompt' && activePost.media.fromProduct
        ? 'Your product'
        : reviewerSourceLabel(activePost?.media?.source)

  const relevanceInfo = getUserFacingRelevance(
    activePost?.media?.imageUrl && !isUserPromptedMedia
      ? {
          relevanceScore: activePost.media.relevanceScore,
          issues: activePost.media.issues
        }
      : null
  )

  // Another version of the idea is another post, on its own page.
  const openVersion = (postId: string) => {
    if (postId === activePost.id) return
    if (!confirmDiscardEdits('Opening another version')) return
    router.push(postHref(postId))
  }

  // A version just written (Add a version) opens at once, for review.
  const handleVersionAdded = (added: PostDetail) => {
    markDataChanged()
    setPosts(prev => [
      added,
      // Its siblings now have one more format between them.
      ...prev.map(p =>
        p.ideaId && p.ideaId === added.ideaId
          ? { ...p, ideaFormats: added.ideaFormats }
          : p
      )
    ])
    if (confirmDiscardEdits('Opening the new version')) {
      router.push(postHref(added.id))
    }
  }

  const activeFormat = formatOf(activePost.formatId)
  // What goes out with the text (src/lib/formats/media.ts), and what the
  // page shows: a carousel picked before it has slides shows the Slides
  // panel to make them.
  const activeMediaFormat = resolveMediaFormat(
    activeFormat,
    activePost.mediaFormat,
    { image: Boolean(activePost.media) }
  )
  const shownMedia: MediaFormat = wantsCarousel ? 'carousel' : activeMediaFormat
  // Made from an image or video the user uploaded (Create from media): it
  // has no idea behind it, so Regenerate writes its hook, body or whole text
  // again from what the AI saw in the media, and its preview shows it whole.
  const madeFromUpload = uploadedMediaOf(activePost.payload) !== null
  // Generate from versions rewrites the post as Regenerate does (from its
  // media or its idea), so it is offered where Regenerate is, once there are
  // versions to pick, and not while the editor is open or another new text
  // is on its way. Edits left unsaved behind Preview are asked about when
  // the dialog opens (confirmRegenerate), as Regenerate asks.
  const canGenerateFromVersions =
    !activePublished &&
    !activePost.postedAt &&
    (madeFromUpload || Boolean(activePost.ideaId)) &&
    latestVersion > 1 &&
    !isEditing &&
    !isSaving &&
    !textReplacing
  // Made from a video the user uploaded: it goes out as uploaded, so the
  // type picker and the recorder give way to the video.
  const uploadedVideo =
    shownMedia === 'video' && uploadedMediaOf(activePost.payload)?.kind === 'video'
  // A short video edited from the user's files: its edit can change.
  const editedVideo = uploadedVideo && uploadedMediaOf(activePost.payload)?.edited === true
  // Set aside by "Text only": the image is kept but does not go out.
  const imageSetAside = activePost.mediaFormat === 'text'
  // Instagram takes no text-only post, so it is not offered there.
  const canGoTextOnly = supportsMediaFormat(activeFormat, 'text')
  // Published (and still there) or marked posted: what went out stays as it
  // is. Deleted from its platform, it can change again.
  const mediaLocked =
    Boolean(activePost.postedAt) ||
    isOnPlatform(activePost.publication) ||
    activePost.publication?.status === 'publishing'
  // Why, for the notes and tooltips that say it can no longer change.
  const lockedReason =
    activePost.publication?.status === 'publishing'
      ? `This post is being published on ${activePlatform.name}`
      : isOnPlatform(activePost.publication)
        ? `This post is published on ${activePlatform.name}`
        : 'This post is marked as posted'

  // Whether the post is ready for its platform, from what is saved.
  const publishChecks = validatePost({
    formatId: activeFormat,
    mediaFormat: activeMediaFormat,
    post: activePost,
    image: { present: Boolean(activePost.media) },
    slides:
      activeMediaFormat !== 'carousel'
        ? []
        : slides
          ? slides.map(s => ({
              position: s.position,
              headline: s.headline,
              body: s.body,
              status: s.status
            }))
          : slidesLoading || slidesError
            ? null
            : [],
    siblings: posts
      .filter(p => p.id !== activePost.id)
      .map(p => ({
        formatId: formatOf(p.formatId),
        text: copyText(formatOf(p.formatId), p)
      }))
  })
  const activeMeter = captionMeter(activeFormat, activePost)

  // The AI planned a carousel for a post that is not one: drafted before
  // carousels were made automatically, or its slides could not be made.
  // Offered in one click, until the reviewer picks a post type themselves.
  const plannedVisual =
    typeof activePost.payload?.visualIdea === 'string'
      ? activePost.payload.visualIdea
      : ''
  const captionSaysSwipe = carouselWording(
    [activePost.hook, activePost.body, activePost.cta].filter(Boolean).join('\n')
  )
  const carouselSuggested =
    !mediaLocked &&
    !activePost.mediaFormat &&
    shownMedia !== 'carousel' &&
    supportsMediaFormat(activeFormat, 'carousel') &&
    (suggestsCarousel(plannedVisual) || captionSaysSwipe !== null)

  // The carousel, swipeable, where the platform shows a post's media; the
  // image a text-only post set aside is not shown, since it does not go out.
  const carouselPreview =
    shownMedia === 'carousel' ? (
      <CarouselViewer
        slides={(slides ?? []).map(s => ({
          id: s.id,
          position: s.position,
          imageUrl: s.imageUrl,
          altText: s.altText,
          status: s.status
        }))}
        platform={activePost.platform}
        title={slides?.[0]?.headline}
        index={slideIndex}
        onIndexChange={setSlideIndex}
        onOpen={setZoomSlide}
        loading={slidesLoading}
        error={slidesError}
      />
    ) : undefined
  const previewImageUrl =
    imageSetAside || shownMedia === 'carousel' ? undefined : activePost.media?.imageUrl
  // A post made from the user's video shows it where the image goes.
  const previewVideo: PreviewVideo | null = uploadedVideo
    ? panelVideo?.postId === activePost.id
      ? panelVideo.video
      : { id: null, url: null }
    : null

  /** Saves what goes out with the text; a carousel without slides waits for them. */
  const handleMediaFormatChange = async (next: MediaFormat) => {
    if (
      next === 'carousel' &&
      !(slides && slides.length > 0) &&
      !(activePost.slideCount ?? 0)
    ) {
      setWantsCarousel(true)
      return
    }
    setWantsCarousel(false)
    if (next === activeMediaFormat && activePost.mediaFormat === next) return
    const id = activePost.id
    setPendingMediaFormat(next)
    try {
      markDataChanged()
      const res = await setPostMediaFormat(id, next)
      if (!res.success) throw new Error(res.error)
      setPosts(prev =>
        prev.map(p =>
          p.id === id
            ? {
                ...p,
                mediaFormat: res.mediaFormat,
                lintFindings: (res.lintFindings as PostDetail['lintFindings']) ?? p.lintFindings
              }
            : p
        )
      )
    } catch (err: any) {
      showToast({
        type: 'error',
        title: 'Post type not changed',
        message: err?.message || 'Could not change the post type'
      })
    } finally {
      setPendingMediaFormat(null)
    }
  }
  // The shape its platform shows images in (LinkedIn 1.91:1, X 16:9,
  // Instagram and Facebook 4:5). Every generated image is made at it; one
  // made for another platform, or found or pasted, is flagged so it can be
  // regenerated to fit.
  const platformShape = FORMATS[activeFormat].imageShape
  const shapeSize = SHAPE_SIZES[platformShape]
  const mediaWidth = activePost.media?.width
  const mediaHeight = activePost.media?.height
  const imageOffShape =
    Boolean(mediaWidth && mediaHeight) &&
    Math.abs(
      Math.log(
        mediaWidth! / mediaHeight! / (shapeSize.width / shapeSize.height)
      )
    ) > 0.06
  // The app publishes this format itself; a Reel or a video script is copied
  // out and posted by hand.
  const canPublish = canPublishFormat(activePost.platform, activeFormat)
  // The user's connection to the platform; null when publishing to it is not
  // set up on this server.
  const publishing = usePlatformPublishing(activePost.platform)
  const isApproved = activePost.status === 'approved'
  const isLive =
    Boolean(activePost.postedAt) || isOnPlatform(activePost.publication)
  // Deleted from its platform, not out again since: the red tag, and a hint.
  const deletedAt = deletedFromPlatformAt(activePost)

  // What to do next, in one sentence, for where the post stands (shown in
  // the status strip under the top bar).
  const nextStep = showPostRejection
    ? 'A reason shapes future drafts.'
    : activePost.status === 'rejected'
      ? 'Approve it if you change your mind.'
      : !isApproved
        ? uploadedVideo
          ? 'Watch the video in the preview, then approve.'
          : 'Check the preview and image, then approve.'
        : isLive
          ? `Live on ${activePlatform.name}.`
          : deletedAt
            ? 'Edit if needed, then publish again.'
            : canPublish && publishing
            ? 'Publish now, schedule it, or copy it.'
            : `Copy it and post it on ${activePlatform.name}.`

  // Review, then publish, in the top bar: Approve or Reject until the post is
  // approved, then Publish now and Schedule. A format the app does not publish
  // (or publishing not set up here) gets Copy post instead. Where the post
  // stands is the status strip's, right under the bar.
  const publishBar = showPostRejection ? (
    <form
      onSubmit={e => {
        e.preventDefault()
        void handleReject(postRejectionReason)
      }}
      // The shortcuts listen on window and skip text fields, so Escape in
      // the reason never reached them; it is handled here, and keys pressed
      // on the form's buttons must not approve or copy.
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'Escape') cancelPostRejection()
      }}
      className="flex min-w-0 flex-wrap items-center justify-end gap-2"
    >
      <input
        type="text"
        autoFocus
        value={postRejectionReason}
        onChange={e => setPostRejectionReason(e.target.value)}
        placeholder="Why reject? Optional"
        aria-label="Why reject this post (optional)"
        className={cn(
          FIELD_CLASS,
          'bg-surface h-8 w-48 max-w-full py-1 text-xs focus:border-rose-500 focus:ring-rose-500/20 sm:w-60'
        )}
      />
      <button
        type="button"
        onClick={cancelPostRejection}
        className={`text-muted hover:text-foreground h-8 cursor-pointer rounded-lg px-2.5 text-[13px] font-medium ${FOCUS_RING}`}
      >
        Cancel
      </button>
      <button
        type="submit"
        disabled={isSaving || textReplacing}
        title={textReplacing ? NEW_TEXT_ON_ITS_WAY : undefined}
        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-[13px] font-semibold text-white shadow-xs transition-colors hover:bg-rose-700 focus-visible:ring-2 focus-visible:ring-rose-500/50 focus-visible:ring-offset-2 focus-visible:outline-none disabled:opacity-50 dark:focus-visible:ring-offset-[#1b1b1f]"
      >
        {isSaving && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}
        {isSaving ? 'Rejecting…' : 'Reject post'}
      </button>
    </form>
  ) : (
    <>
      {isApproved ? (
        <>
          {canPublish && (
            <PublishControls
              key={activePost.id}
              platform={activePost.platform}
              formatId={activeFormat}
              postId={activePost.id}
              postedAt={activePost.postedAt ?? null}
              publication={activePost.publication}
              media={activeMediaFormat}
              slideCount={slides?.length ?? activePost.slideCount ?? 0}
              unsavedEdits={hasUnsavedEdits}
              textReplacing={textReplacing}
              otherVersionShown={
                viewingOther && viewedVersion
                  ? { shown: viewedVersion.number, inUse: inUseVersion }
                  : null
              }
              review={{
                // The saved text, as Copy post gives it: what Approve
                // stored, and so what goes out.
                text:
                  formatOf(activePost.formatId) === 'linkedin.post'
                    ? platformPostText(activePost, activePlatform)
                    : copyText(formatOf(activePost.formatId), activePost),
                imageUrl: activePost.media?.imageUrl ?? null
              }}
              onChange={publication => {
                const id = activePost.id
                // Deleted from its platform: deletePublishedPost cleared its
                // posted_at, so the page unlocks without a reload.
                const deleted = Boolean(
                  publication?.status === 'published' && publication.deletedAt
                )
                setPosts(prev =>
                  prev.map(p =>
                    p.id === id
                      ? {
                          ...p,
                          publication,
                          ...(deleted && {
                            postedAt: null,
                            deletedFromPlatformAt: publication!.deletedAt
                          })
                        }
                      : p
                  )
                )
              }}
            />
          )}
          {(!canPublish || !publishing) && !isLive && (
            <button
              type="button"
              onClick={handleCopyPost}
              title="Copy (C)"
              className={buttonClassName({
                size: 'sm',
                className: `font-semibold shadow-xs ${FOCUS_RING}`
              })}
            >
              {copiedPost ? (
                <Check aria-hidden className="h-3.5 w-3.5" />
              ) : (
                <Copy aria-hidden className="h-3.5 w-3.5" />
              )}
              {copiedPost ? 'Post copied' : 'Copy post'}
            </button>
          )}
          {!activePublished && (
            <button
              type="button"
              onClick={() => setShowPostRejection(true)}
              disabled={textReplacing}
              title={textReplacing ? NEW_TEXT_ON_ITS_WAY : 'Reject (R)'}
              className={`text-muted h-8 cursor-pointer rounded-lg px-1.5 text-[12px] hover:text-rose-600 disabled:opacity-50 dark:hover:text-rose-400 ${FOCUS_RING}`}
            >
              Reject instead
            </button>
          )}
        </>
      ) : (
        <>
          {activePost.status !== 'rejected' && (
            <button
              type="button"
              onClick={() => setShowPostRejection(true)}
              disabled={isSaving || textReplacing}
              title={textReplacing ? NEW_TEXT_ON_ITS_WAY : 'Reject (R)'}
              className={`border-border bg-surface text-foreground flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-semibold transition-colors hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:text-rose-300 ${FOCUS_RING}`}
            >
              <X aria-hidden className="h-3.5 w-3.5" />
              Reject
            </button>
          )}
          <button
            type="button"
            onClick={handleApprove}
            // Not while Regenerate or Restore writes a new text: the approval
            // would land after it, on text nobody has read.
            disabled={isSaving || textReplacing || viewingOther}
            title={
              textReplacing
                ? NEW_TEXT_ON_ITS_WAY
                : viewingOther
                  ? otherVersionTitle
                  : 'Approve (A)'
            }
            className={buttonClassName({
              size: 'sm',
              className: `font-semibold shadow-xs ${FOCUS_RING}`
            })}
          >
            {isSaving ? (
              <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCircle2 aria-hidden className="h-3.5 w-3.5" />
            )}
            {isSaving
              ? 'Saving…'
              : activePost.status === 'rejected'
                ? 'Approve instead'
                : 'Approve'}
          </button>
        </>
      )}
    </>
  )

  // What every new image takes from the Brand Theme, for its link's tooltip.
  const brandTitle =
    brand.hasLogo && brand.colors.length > 0
      ? 'Your logo and brand colours go on every image'
      : brand.hasLogo
        ? 'Your logo goes on every image'
        : brand.colors.length > 0
          ? 'Your brand colours go into every image'
          : 'No logo or brand colours yet'

  // Regenerate and a version switch replace the text, and showing another
  // version replaces the editor's, so they ask about unsaved edits.
  const confirmRegenerate = () => confirmDiscardEdits('Writing a new version')
  const confirmViewVersion = () => confirmDiscardEdits('Showing another version')

  // Puts the version shown in use: it is what is approved and published from
  // now on. No version is added. An approved post goes back to review, and
  // scheduled publishing is called off, so that is asked first.
  const handleUseVersion = async () => {
    if (!viewedVersion || !viewingOther) return
    const number = viewedVersion.number
    const scheduled = activePost.publication?.status === 'scheduled'
    if (
      (activePost.status === 'approved' || scheduled) &&
      !window.confirm(
        `Use Version ${number} instead of Version ${inUseVersion}? The post goes back to review${
          scheduled ? ' and its scheduled publishing is cancelled' : ''
        }; approve it again to publish it.`
      )
    ) {
      return
    }
    if (!confirmDiscardEdits(`Using Version ${number}`)) return
    setTextReplacing(true)
    try {
      markDataChanged()
      const res = await switchPostVersion(activePost.id, number)
      if (!res.success || !res.post) {
        throw new Error((!res.success && res.error) || 'That version could not be put in use.')
      }
      replacePostText(res.post)
      setIsEditing(false)
      showToast({
        type: 'success',
        title: `Version ${number} in use`,
        message:
          res.post.status === 'awaiting_review'
            ? 'Approve it once it reads right. The other versions are kept.'
            : 'The other versions are kept.'
      })
    } catch (err: unknown) {
      showToast({
        type: 'error',
        title: 'Version not switched',
        message: err instanceof Error ? err.message : 'That version could not be put in use.'
      })
    } finally {
      setTextReplacing(false)
    }
  }

  // Under the top bar, one slim row: how far the post has come, what to do
  // next, and once it is decided here, the next post waiting for review. The
  // shortcuts (A, R, C) are in the buttons' tooltips.
  const statusStrip = (
    <div className="border-border bg-surface flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border px-4 py-2.5 shadow-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <PostProgress
          post={activePost}
          canSchedule={canPublish && Boolean(publishing)}
        />
        {/* Deleted from its platform: a red tag beside its status. */}
        <DeletedFromPlatformTag post={activePost} />
      </div>
      <span aria-hidden className="bg-border hidden h-5 w-px shrink-0 @2xl:block" />
      {/* A minimum width, so on a narrow screen it takes a line of its own
          instead of being squeezed beside the steps a word per line. */}
      <p className="text-muted min-w-48 flex-1 text-[13px]">{nextStep}</p>
      {decidedHere && nextReviewId && (
        <Link
          href={postHref(nextReviewId)}
          className={buttonClassName({
            variant: 'secondary',
            size: 'sm',
            className: `shrink-0 font-semibold ${FOCUS_RING}`
          })}
        >
          Review next
          <ArrowRight aria-hidden className="h-3.5 w-3.5" />
        </Link>
      )}
    </div>
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        // The publish controls share the bar, on a row of their own when
        // they do not fit beside the title.
        wrapActions
        breadcrumbs={[back]}
        // The platform's logo beside the title and its byline, which line
        // up under each other (PageHeader's description would sit under
        // the back link instead).
        title={
          <div className="flex min-w-0 items-center gap-3">
            <PlatformMark
              platform={activePost.platform}
              colored
              className="h-9 w-9 shrink-0"
            />
            <div className="min-w-0">
              <h1 className="text-foreground flex min-w-0 items-center gap-2 text-lg leading-tight font-bold tracking-tight">
                <span className="truncate">{FORMATS[activeFormat].label}</span>
                {activePost.hiddenAt && (
                  <span className="border-border bg-surface-hover text-muted shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-semibold">
                    Hidden
                  </span>
                )}
              </h1>
              <p className="text-muted mt-0.5 truncate text-xs sm:text-sm">
                {activePost.accountName} · Drafted{' '}
                <span title={formatAbsoluteDateTime(activePost.createdAt)}>
                  {hasMounted
                    ? formatRelativeDate(activePost.createdAt)
                    : formatAbsoluteDate(activePost.createdAt)}
                </span>
              </p>
            </div>
          </div>
        }
        actions={
          // Fragments, so every control wraps in the bar's own row.
          <>
            {publishBar}
            <span aria-hidden className="bg-border hidden h-5 w-px sm:block" />
            <button
              type="button"
              // The server refuses too: it may be on its platform any moment.
              disabled={
                isSaving || activePost.publication?.status === 'publishing'
              }
              onClick={openDeleteDialog}
              aria-label="Delete post"
              title={
                activePost.publication?.status === 'publishing'
                  ? `It is being published to ${activePlatform.name} right now`
                  : 'Delete post'
              }
              className={`border-border text-muted flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition-colors hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:text-rose-400 ${FOCUS_RING}`}
            >
              <Trash2 aria-hidden className="h-4 w-4" />
            </button>
          </>
        }
      />

      {showDeleteDialog && activePost && (
        <ConfirmDialog
          title="Delete this post?"
          description={
            <>
              This can’t be undone.
              {activePost.publication?.status === 'scheduled' &&
                ' Scheduled publishing stops.'}
              {canDeleteFromPlatform && (
                <label className="text-foreground mt-3 flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    checked={alsoDeleteFromPlatform}
                    disabled={isDeleting}
                    onChange={e => setAlsoDeleteFromPlatform(e.target.checked)}
                    className="mt-1 accent-rose-600"
                  />
                  <span>Also delete it from {activePlatform.name}</span>
                </label>
              )}
            </>
          }
          confirmLabel="Delete post"
          pendingLabel="Deleting…"
          pending={isDeleting}
          onCancel={() => setShowDeleteDialog(false)}
          onConfirm={() => void handleDelete()}
        />
      )}

      {showRemoveMediaDialog && activePost.media && (
        <ConfirmDialog
          title="Remove this image?"
          description={
            <>
              {(activePost.media.version ?? 1) > 1 && 'Earlier versions go too. '}
              This can’t be undone.
            </>
          }
          confirmLabel="Remove image"
          pendingLabel="Removing…"
          pending={mediaBusyHere}
          onCancel={() => setShowRemoveMediaDialog(false)}
          onConfirm={() => void handleRemoveMedia()}
        />
      )}

      {/* Full width, 16px in from each side (24px from sm), lined up with
          the top bar's title. Sized by its own width (the
          sidebar takes part of the screen), so the columns use @-variants.
          With two columns, each card scrolls on its own inside the screen's
          height, so no card runs past the bottom of the screen. */}
      <div className="bg-surface-hover/30 @container flex min-h-0 flex-1 flex-col">
        <div className="clear-help-button flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 sm:px-6 @3xl:overflow-hidden @3xl:after:hidden">
          {statusStrip}
          {/* The idea's versions (LinkedIn, X…), and Add a version */}
          <IdeaVersions
            post={activePost}
            posts={posts}
            enabledFormats={enabledFormats}
            disabled={isSaving}
            onOpen={openVersion}
            onAdded={handleVersionAdded}
            className="shrink-0"
          />
          {/* Left: how the post will look. Right: its image, in a narrower
              panel. Two rows from @3xl: the header rows share the first
              (each column is a subgrid), so the two cards always start level
              in the second, even when a header wraps. */}
          <div className="grid grid-cols-1 gap-x-6 gap-y-3 @3xl:min-h-0 @3xl:flex-1 @3xl:grid-cols-[minmax(0,1fr)_clamp(18rem,32%,32rem)] @3xl:grid-rows-[auto_minmax(0,1fr)] @6xl:gap-x-8">
            {/* LEFT COLUMN: the post as it will appear, and its text */}
            <div className="flex min-w-0 flex-col gap-3 @3xl:row-span-2 @3xl:grid @3xl:grid-rows-subgrid">
              <div className="relative flex min-h-8 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                  <span className="text-muted inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider uppercase">
                    <Eye aria-hidden className="h-3.5 w-3.5" />
                    {formatOf(activePost.formatId) === 'linkedin.post'
                      ? `${activePlatform.name} preview`
                      : previewTitle(activePost.formatId)}
                  </span>
                  {/* Which version of the text the preview shows. */}
                  <VersionSwitcher
                    key={activePost.id}
                    post={activePost}
                    viewing={viewedVersion && viewingOther ? viewedVersion.number : inUseVersion}
                    onView={setViewedVersion}
                    confirmView={confirmViewVersion}
                    disabled={isSaving || textReplacing}
                    onGenerate={
                      canGenerateFromVersions
                        ? () => {
                            if (confirmRegenerate()) setGenerateOpen(true)
                          }
                        : undefined
                    }
                  />
                  {generateOpen && (
                    <GenerateFromVersionsDialog
                      key={`generate-${activePost.id}`}
                      post={activePost}
                      onClose={() => setGenerateOpen(false)}
                      onDone={replacePostText}
                      onBusyChange={setTextReplacing}
                    />
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={handleCopyPost}
                    title="Copy (C)"
                    className={TOOL_BUTTON}
                  >
                    {copiedPost ? (
                      <Check aria-hidden className="h-3.5 w-3.5" />
                    ) : (
                      <Copy aria-hidden className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedPost ? 'Copied' : 'Copy text'}</span>
                  </button>
                  {/* LinkedIn's preview has its own copy button on the comment. */}
                  {copyableComment &&
                    formatOf(activePost.formatId) !== 'linkedin.post' && (
                      <button
                        type="button"
                        onClick={handleCopyComment}
                        className={TOOL_BUTTON}
                      >
                        {copiedComment ? (
                          <Check aria-hidden className="h-3.5 w-3.5" />
                        ) : (
                          <MessageSquare aria-hidden className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {copiedComment
                            ? 'Copied'
                            : `Copy ${activeCommentLabel.toLowerCase()}`}
                        </span>
                      </button>
                    )}
                  {/* A published post (or one marked posted) keeps the text
                      that went out; regenerateDraft refuses it too. */}
                  {!activePublished &&
                    !activePost.postedAt &&
                    (madeFromUpload ? (
                      <MediaRegenerateControl
                        key={activePost.id}
                        post={activePost}
                        // One new text at a time, a version switch's too. It
                        // writes from the version in use, so not while
                        // another one is shown.
                        disabled={isEditing || isSaving || textReplacing || viewingOther}
                        confirmStart={confirmRegenerate}
                        onBusyChange={setTextReplacing}
                        onDone={replacePostText}
                        buttonClassName={TOOL_BUTTON}
                      />
                    ) : (
                      <RegenerateControl
                        key={activePost.id}
                        post={activePost}
                        // One new text at a time, a version switch's too. It
                        // writes from the version in use, so not while
                        // another one is shown.
                        disabled={isEditing || isSaving || textReplacing || viewingOther}
                        confirmStart={confirmRegenerate}
                        onBusyChange={setTextReplacing}
                        onDone={replacePostText}
                        buttonClassName={TOOL_BUTTON}
                      />
                    ))}
                  <button
                    type="button"
                    onClick={() => setIsEditing(!isEditing)}
                    // Published or marked posted: its text stays as it went
                    // out (updateDraft refuses it too). Shut too while a new
                    // version is written. An open editor can still be closed.
                    disabled={(mediaLocked || textReplacing) && !isEditing}
                    title={
                      isEditing
                        ? undefined
                        : mediaLocked
                          ? `${lockedReason}, so its text can no longer change`
                          : textReplacing
                            ? 'A new version of the text is on its way; edit it once it is in'
                            : viewingOther && viewedVersion
                              ? `Edit Version ${viewedVersion.number}; saving it makes a new version`
                              : undefined
                    }
                    className={
                      isEditing
                        ? cn(TOOL_BUTTON, 'border-foreground/25 bg-surface-hover')
                        : TOOL_BUTTON
                    }
                  >
                    {isEditing ? (
                      <Eye aria-hidden className="h-3.5 w-3.5" />
                    ) : (
                      <Edit2 aria-hidden className="text-accent h-3.5 w-3.5" />
                    )}
                    <span>{isEditing ? 'Preview' : 'Edit text'}</span>
                  </button>
                </div>
              </div>

              {/* The column's scrolling part; the card is centred in it at a
                  feed-like width. */}
              <div className="min-h-0 @3xl:overflow-y-auto">
                <div className="mx-auto w-full max-w-4xl space-y-3">
                  {viewingOther && viewedVersion && (
                    <div
                      role="status"
                      className="border-accent/40 bg-accent/10 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-3 py-2 text-xs"
                    >
                      <History aria-hidden className="text-accent h-3.5 w-3.5 shrink-0" />
                      <p className="text-foreground min-w-0 flex-1 leading-snug">
                        <span className="font-semibold">
                          {isEditing ? 'Editing' : 'Viewing'} Version{' '}
                          {viewedVersion.number} of {latestVersion}
                        </span>
                        <span className="text-muted">
                          {isEditing
                            ? `. Saving makes Version ${latestVersion + 1} and puts it in use; Version ${viewedVersion.number} stays as it is.`
                            : `. Version ${inUseVersion} is in use: it is the one approved, scheduled and published.`}
                        </span>
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        {!mediaLocked && !isEditing && (
                          <button
                            type="button"
                            onClick={() => void handleUseVersion()}
                            disabled={isSaving || textReplacing}
                            className={buttonClassName({
                              size: 'sm',
                              className: `h-7 font-semibold ${FOCUS_RING}`
                            })}
                          >
                            {textReplacing ? (
                              <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check aria-hidden className="h-3.5 w-3.5" />
                            )}
                            Use this version
                          </button>
                        )}
                        {!mediaLocked && !isEditing && (
                          <button
                            type="button"
                            onClick={() => setIsEditing(true)}
                            disabled={isSaving || textReplacing}
                            className={TOOL_BUTTON}
                          >
                            <Edit2 aria-hidden className="text-accent h-3.5 w-3.5" />
                            <span>Edit</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (confirmViewVersion()) {
                              setViewedVersion(null)
                              setIsEditing(false)
                            }
                          }}
                          disabled={isSaving || textReplacing}
                          className={`text-muted hover:text-foreground h-7 cursor-pointer rounded-lg px-2 text-xs font-medium disabled:opacity-50 ${FOCUS_RING}`}
                        >
                          Back to Version {inUseVersion}
                        </button>
                      </div>
                    </div>
                  )}
                  {/* Content Gap Finder: on the version in use, run on request,
                      above the post. */}
                  {!isEditing && !viewingOther && !textReplacing && (
                    <PostGapPanel
                      key={activePost.id}
                      postId={activePost.id}
                      text={{
                        hook: activePost.hook || '',
                        body: activePost.body || '',
                        firstComment: activePost.firstComment || ''
                      }}
                      cta={activePost.cta ?? null}
                      platformName={activePlatform.name}
                      lockedReason={mediaLocked ? lockedReason : null}
                      blocked={isSaving || hasUnsavedEdits}
                      onApplied={handleGapApplied}
                    />
                  )}
                  {/* IN-PLACE TEXT EDITOR OR REALISTIC FEED PREVIEW */}
                  <PostTextEditor
                    // A new text in use (Regenerate, a version switch) or
                    // another version shown starts the editor afresh. Not on
                    // a save or hook swap: remounting then threw away the
                    // other unsaved edits.
                    key={`${activePost.id}-${editorResets}-${viewedVersion && viewingOther ? viewedVersion.number : 'in-use'}`}
                    ref={editorRef}
                    post={shownPost}
                    open={isEditing}
                    saving={isSaving}
                    onDirtyChange={setHasUnsavedEdits}
                    onSave={handleSaveEdits}
                    onClose={() => setIsEditing(false)}
                    lockedReason={mediaLocked ? lockedReason : null}
                  />
                  {!isEditing &&
                    formatOf(activePost.formatId) !== 'linkedin.post' && (
                      <div className="flex w-full justify-center">
                        <VariantPreview
                          key={`${activePost.id}-${gapsApplied}`}
                          formatId={formatOf(activePost.formatId)}
                          authorName={activePost.accountName}
                          authorInitials={authorInitials}
                          hook={shownPost.hook || ''}
                          body={shownPost.body || ''}
                          cta={shownPost.cta}
                          hashtags={shownPost.hashtags}
                          firstComment={shownPost.firstComment}
                          payload={shownPost.payload}
                          mediaUrl={previewImageUrl}
                          mediaAltText={activePost.media?.altText}
                          carousel={carouselPreview}
                          video={previewVideo}
                          onMediaClick={
                            activePost.media?.imageUrl
                              ? () => setIsImageZoomOpen(true)
                              : undefined
                          }
                          expandedByDefault={gapsApplied > 0}
                        />
                      </div>
                    )}
                  {!isEditing &&
                    formatOf(activePost.formatId) === 'linkedin.post' && (
                      <div className="flex w-full justify-center">
                        <PostPreview
                          key={`${activePost.id}-${gapsApplied}`}
                          platform={activePlatform}
                          authorName={activePost.accountName}
                          authorHeadline={activePost.accountHeadline}
                          authorInitials={authorInitials}
                          hook={shownPost.hook || ''}
                          body={shownPost.body || ''}
                          cta={shownPost.cta}
                          hashtags={shownPost.hashtags}
                          mediaUrl={previewImageUrl}
                          mediaAltText={activePost.media?.altText}
                          carousel={carouselPreview}
                          video={previewVideo}
                          onMediaClick={
                            activePost.media?.imageUrl
                              ? () => setIsImageZoomOpen(true)
                              : undefined
                          }
                          // Swapping the hook edits the post, so it's offered
                          // only while active, never once it went out, and
                          // not on another version than the one in use.
                          hookOptions={
                            !mediaLocked && !viewingOther && hookOptions.length > 1
                              ? hookOptions
                              : []
                          }
                          onSelectHook={handleSwapHook}
                          hookSwapDisabled={isSaving || textReplacing}
                          firstComment={shownPost.firstComment || ''}
                          onCopyFirstComment={handleCopyComment}
                          firstCommentCopied={copiedComment}
                          expandedByDefault={madeFromUpload || gapsApplied > 0}
                          commentExpandedByDefault={gapsApplied > 0}
                        />
                      </div>
                    )}
                  {!isEditing && (
                    <SkillsUsedNote skills={shownPost.skillsUsed} className="px-1" />
                  )}
                  {/* The checks are on the version in use, so not shown with another. */}
                  {!isEditing && !viewingOther && (
                    <PublishChecks
                      platformName={activePlatform.name}
                      meter={activeMeter}
                      checks={publishChecks}
                    />
                  )}
                  {!isEditing && <PostCostCard usage={activePost.usage} />}
                </div>
              </div>
            </div>

            {/* RIGHT COLUMN: the image. Its header shares the preview
                header's row. */}
            <div className="flex min-w-0 flex-col gap-3 @3xl:row-span-2 @3xl:grid @3xl:grid-rows-subgrid">
              <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 px-1">
                {/* What goes out with the text: text only, an image or a carousel. */}
                {uploadedVideo ? (
                  <span className="text-muted inline-flex items-center gap-1.5 text-xs font-medium">
                    <Clapperboard aria-hidden className="h-3.5 w-3.5" />
                    Your video
                  </span>
                ) : (
                  <PostTypePicker
                    formatId={activeFormat}
                    value={shownMedia}
                    onChange={next => void handleMediaFormatChange(next)}
                    disabled={mediaLocked || pendingMediaFormat !== null || mediaBusyHere}
                    pending={pendingMediaFormat}
                  />
                )}
                {/* Who chose the image: nothing else here says so. The type
                    is the picker's, loading and errors the card's. */}
                {shownMedia === 'image' &&
                  !imageSetAside &&
                  activePost.media?.imageUrl &&
                  isUserPromptedMedia && (
                    <StatusChip tone="brand" icon={Sparkles} size="xs">
                      {reviewerMediaLabel}
                    </StatusChip>
                  )}
              </div>

              {/* Its scrolling end clears the round help button over this
                  corner (globals.css), once the columns scroll on their own. */}
              <div className="clear-help-button min-h-0 after:hidden @3xl:overflow-y-auto @3xl:after:block">
                {/* Zoom viewer — portals to <body>, so its position here is irrelevant */}
                {isImageZoomOpen && activePost.media?.imageUrl && (
                  <ImageLightbox
                    src={activePost.media.imageUrl}
                    alt={activePost.media.altText || 'Post image'}
                    width={activePost.media.width || 2048}
                    height={activePost.media.height || 1072}
                    onClose={() => setIsImageZoomOpen(false)}
                  />
                )}
                {/* IMAGE CARD: the post's image, and making a new one with AI.
                  Its notices sit inside it, so the card never drops below
                  the preview's top edge. */}
                {/* Slides on the review screen: zoomed one at a time. */}
                {zoomSlide !== null && slides?.[zoomSlide]?.imageUrl && (
                  <ImageLightbox
                    src={slides[zoomSlide].imageUrl!}
                    alt={slides[zoomSlide].altText || `Slide ${zoomSlide + 1}`}
                    width={1080}
                    height={1350}
                    onClose={() => setZoomSlide(null)}
                  />
                )}
                {carouselSuggested && (
                  <div className="bg-accent/5 mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-2xl px-4 py-3 text-[13px]">
                    <span
                      className="text-foreground inline-flex min-w-0 flex-1 items-center gap-2"
                      title={
                        captionSaysSwipe
                          ? `Its caption says “${captionSaysSwipe}”: make the slides it promises`
                          : undefined
                      }
                    >
                      <Layers aria-hidden className="text-accent h-4 w-4 shrink-0" />
                      Planned as a carousel
                    </span>
                    <button
                      type="button"
                      onClick={() => setWantsCarousel(true)}
                      disabled={pendingMediaFormat !== null || mediaBusyHere}
                      className={buttonClassName({
                        variant: 'secondary',
                        size: 'sm',
                        className: FOCUS_RING
                      })}
                    >
                      Make carousel
                    </button>
                  </div>
                )}
                {editedVideo ? (
                  // VIDEO CARD: a short video edited from the user's files.
                  <EditedVideoPanel
                    key={activePost.id}
                    postId={activePost.id}
                    locked={mediaLocked ? lockedReason : null}
                    onPreviewVideo={handlePreviewVideo}
                  />
                ) : uploadedVideo ? (
                  // VIDEO CARD: the video the post was made from, as uploaded.
                  <UploadedVideoPanel
                    key={activePost.id}
                    postId={activePost.id}
                    locked={mediaLocked ? lockedReason : null}
                    onPreviewVideo={handlePreviewVideo}
                  />
                ) : shownMedia === 'video' && isVideoFormat(activeFormat) ? (
                  // VIDEO CARD: a Reel's or Short's video, apart from the image tools.
                  VIDEO_GENERATION_ENABLED ? (
                    <VideoPanel
                      key={activePost.id}
                      postId={activePost.id}
                      formatId={activeFormat}
                      locked={mediaLocked ? lockedReason : null}
                    />
                  ) : null
                ) : shownMedia === 'carousel' ? (
                  // SLIDES CARD: a carousel's slides, each edited on its own.
                  <div className="border-border bg-surface rounded-2xl border p-4 shadow-sm">
                    <SlidesPanel
                      postId={activePost.id}
                      formatId={activeFormat}
                      slides={slides}
                      loading={slidesLoading}
                      onSlidesChange={next => {
                        setSlides(next)
                        const id = activePost.id
                        setPosts(prev =>
                          prev.map(p => (p.id === id ? { ...p, slideCount: next.length } : p))
                        )
                      }}
                      onGenerated={result => {
                        setSlides(result.slides)
                        setWantsCarousel(false)
                        const id = activePost.id
                        setPosts(prev =>
                          prev.map(p =>
                            p.id === id
                              ? {
                                  ...p,
                                  mediaFormat: 'carousel',
                                  slideCount: result.slides.length,
                                  lintFindings:
                                    (result.lintFindings as PostDetail['lintFindings']) ??
                                    p.lintFindings
                                }
                              : p
                          )
                        )
                      }}
                      activeIndex={slideIndex}
                      onActiveIndexChange={setSlideIndex}
                      locked={mediaLocked}
                      drawsPictures={isPictureStyle(
                        renderingStyleOf(brand.style)
                      )}
                      likeMyPosts={brand.style === LIKE_MY_POSTS}
                      loadError={slidesError}
                      onRetryLoad={retrySlides}
                    />
                  </div>
                ) : imageSetAside ? (
                  <div className="border-border bg-surface space-y-1 rounded-2xl border p-4 shadow-xs">
                    <p className="text-foreground text-sm font-semibold">Text only</p>
                    {(mediaLocked || activePost.media) && (
                      <p className="text-muted text-[13px]">
                        {mediaLocked ? `${lockedReason}.` : 'Its image is kept.'}
                      </p>
                    )}
                  </div>
                ) : (
                <div className="border-border bg-surface space-y-4 rounded-2xl border p-4 shadow-xs">
                  {isMediaLoading && !mediaBusyHere && (
                    <p
                      className="text-muted inline-flex items-center gap-1.5 text-xs"
                      title="Media actions here unlock when it finishes"
                    >
                      <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
                      Busy with another post’s image
                    </p>
                  )}

                  {/* ERROR BANNER */}
                  {mediaError && (
                    <div
                      role="alert"
                      className="flex items-center justify-between gap-2 rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-400"
                    >
                      <span>{mediaError}</span>
                      <button
                        type="button"
                        onClick={() => setMediaError(null)}
                        aria-label="Dismiss"
                        className={`cursor-pointer rounded-md p-1 hover:text-rose-800 dark:hover:text-rose-300 ${FOCUS_RING}`}
                      >
                        <X aria-hidden className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {/* NEUTRAL NOTICE (e.g. generation stopped) */}
                  {mediaNotice && (
                    <div className="bg-surface-hover text-muted flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs">
                      <span className="flex items-center gap-1.5">
                        <Info aria-hidden className="h-3.5 w-3.5 shrink-0" />
                        {mediaNotice}
                      </span>
                      <button
                        type="button"
                        onClick={() => setMediaNotice(null)}
                        aria-label="Dismiss"
                        className={`hover:text-foreground cursor-pointer rounded-md p-1 ${FOCUS_RING}`}
                      >
                        <X aria-hidden className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {/* MEDIA RELEVANCE WARNING (if weak or unrelated). An image the
                      reviewer described is not scored, but its lettering is. */}
                  {activePost.media?.imageUrl &&
                    (isUserPromptedMedia
                      ? Boolean(activePost.media.issues?.length)
                      : !relevanceInfo.isPass) && (
                      <div className="space-y-2 rounded-lg bg-amber-500/10 p-3 text-xs">
                        <p
                          className="flex items-center gap-2 font-semibold text-amber-800 dark:text-amber-400"
                          title={
                            activePost.media.issues?.length
                              ? undefined
                              : (relevanceInfo.warningMessage ?? undefined)
                          }
                        >
                          <AlertTriangle aria-hidden className="h-4 w-4 shrink-0 text-amber-500" />
                          {activePost.media.issues?.length
                            ? 'Check this image'
                            : 'May not match the post'}
                        </p>
                        {/* Every problem the checks found, not just the first (a
                            misspelt label and a covered headline need different
                            fixes), folded so the warning stays one line. */}
                        {activePost.media.issues?.length ? (
                          <details className="group">
                            <summary
                              className={`inline-flex cursor-pointer list-none items-center gap-1 rounded text-amber-800 dark:text-amber-300/80 [&::-webkit-details-marker]:hidden ${FOCUS_RING}`}
                            >
                              {activePost.media.issues.length === 1
                                ? '1 issue'
                                : `${activePost.media.issues.length} issues`}
                              <ChevronDown
                                aria-hidden
                                className="h-3.5 w-3.5 transition-transform group-open:rotate-180 motion-reduce:transition-none"
                              />
                            </summary>
                            <ul className="mt-1.5 list-disc space-y-0.5 pl-4 leading-relaxed text-amber-800 dark:text-amber-300/80">
                              {activePost.media.issues.map(issue => (
                                <li key={issue}>{issue}</li>
                              ))}
                            </ul>
                          </details>
                        ) : null}
                        {!mediaLocked && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isMediaLoading}
                            onClick={() => {
                              setShowStockInput(true)
                              setShowCustomUrlInput(false)
                            }}
                            className="border-border bg-surface hover:bg-surface-hover h-7 cursor-pointer rounded-lg border px-2.5 text-xs font-medium transition-colors"
                          >
                            Change media
                          </button>
                          {/* Sets the image aside, as the post type
                              picker's Text only does: nothing is deleted. */}
                          {canGoTextOnly && (
                            <button
                              type="button"
                              disabled={isMediaLoading || pendingMediaFormat !== null}
                              onClick={() => void handleMediaFormatChange('text')}
                              className="text-muted hover:text-foreground hover:bg-surface-hover h-7 cursor-pointer rounded-lg px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Use text only
                            </button>
                          )}
                        </div>
                        )}
                      </div>
                    )}

                  {mediaBusyHere ? (
                    <div className="bg-surface-hover/60 text-muted flex flex-col items-center justify-center gap-2 rounded-xl py-8 text-[13px]">
                      <Loader2 aria-hidden className="text-accent h-5 w-5 animate-spin" />
                      <p className="text-foreground font-medium">
                        {mediaLoadingText || 'Processing…'}
                      </p>
                    </div>
                  ) : activePost.media?.imageUrl ? (
                    <div className="space-y-4">
                      <button
                        type="button"
                        onClick={() => setIsImageZoomOpen(true)}
                        aria-label="Zoom image"
                        className="group border-border relative block w-full cursor-zoom-in overflow-hidden rounded-xl border bg-neutral-900"
                      >
                        <Image
                          src={activePost.media.imageUrl}
                          alt={activePost.media.altText || 'Generated visual'}
                          width={activePost.media.width || 2048}
                          height={activePost.media.height || 1072}
                          className="h-auto max-h-72 w-full object-contain"
                          unoptimized
                          // Above the fold, and often the page's largest paint.
                          loading="eager"
                        />
                        <span
                          aria-hidden
                          className="pointer-events-none absolute top-2 right-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                        >
                          <ZoomIn className="h-3.5 w-3.5" />
                        </span>
                      </button>
                      {/* Which image this is, and what to do with it */}
                      <div className="border-border text-muted flex flex-wrap items-center gap-x-2 gap-y-1 border-b pb-4 text-xs tabular-nums">
                        <span className="text-foreground font-medium">
                          v{activePost.media.version || 1}
                        </span>
                        <span aria-hidden>·</span>
                        {activePost.media.width && activePost.media.height ? (
                          <span>
                            {activePost.media.width} × {activePost.media.height}
                          </span>
                        ) : (
                          <span className="capitalize">
                            {activePost.media.mode.replace('_', ' ')}
                          </span>
                        )}
                        {activePost.media.workflow === 'edit' && (
                          <>
                            <span>·</span>
                            <span>edited</span>
                          </>
                        )}
                        <span className="ml-auto flex items-center gap-4">
                          <button
                            type="button"
                            onClick={handleDownloadMedia}
                            className="text-foreground hover:text-accent inline-flex cursor-pointer items-center gap-1.5 font-medium hover:underline"
                          >
                            <Download aria-hidden className="h-3.5 w-3.5" />
                            Download
                          </button>
                          {!mediaLocked && (
                            <button
                              type="button"
                              disabled={isMediaLoading}
                              onClick={() => setShowRemoveMediaDialog(true)}
                              className="text-muted inline-flex cursor-pointer items-center gap-1.5 font-medium hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Remove
                            </button>
                          )}
                        </span>
                      </div>
                    </div>
                  ) : isActiveImageLoading ? (
                    <div className="bg-surface-hover/60 text-muted flex items-center justify-center gap-2 rounded-xl py-8 text-[13px]">
                      <Loader2 aria-hidden className="text-accent h-4 w-4 animate-spin" />
                      <span>Loading…</span>
                    </div>
                  ) : activeImageLoadError ? (
                    // The image is still attached; only this load failed.
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-400">
                      <span
                        className="flex items-center gap-1.5"
                        title={activeImageLoadError}
                      >
                        <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
                        Image didn’t load
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={retryImageLoad}
                          className="border-border bg-surface hover:bg-surface-hover text-foreground h-7 shrink-0 cursor-pointer rounded-lg border px-2.5 text-xs font-medium transition-colors"
                        >
                          Retry
                        </button>
                        {/* An image that will not load can still be deleted,
                            after the same question as under a loaded one. */}
                        {!mediaLocked && (
                          <button
                            type="button"
                            disabled={isMediaLoading}
                            onClick={() => setShowRemoveMediaDialog(true)}
                            className="text-muted inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors hover:bg-rose-500/10 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Remove
                          </button>
                        )}
                      </span>
                    </div>
                  ) : activePost.mediaFailure ? (
                    // Drafting tried to make an image for this post and could not.
                    <div
                      className="flex items-center gap-1.5 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-400"
                      title={activePost.mediaFailure}
                    >
                      <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
                      <span>Drafting couldn’t make an image</span>
                    </div>
                  ) : null}

                  {/* An image in another platform's shape (made before, or
                      found or pasted): the platform would crop or pad it. */}
                  {activePost.media?.imageUrl &&
                    imageOffShape &&
                    !mediaLocked &&
                    !mediaBusyHere && (
                      <p
                        className="text-muted flex items-center gap-1.5 text-xs"
                        title={`Not ${activePlatform.name}’s ${platformShape} shape. Regenerate it for one sized to fit.`}
                      >
                        <Info aria-hidden className="h-3.5 w-3.5 shrink-0" />
                        May be cropped on {activePlatform.name}
                      </p>
                    )}

                  {/* Published or marked posted: the image that went out stays,
                      so none of the ways to change it are offered (the media
                      route and actions refuse them too). */}
                  {mediaLocked ? (
                    <div className="space-y-2.5">
                      <p className="text-muted flex items-center gap-1.5 text-xs">
                        <Info aria-hidden className="h-3.5 w-3.5 shrink-0" />
                        <span>{lockedReason}.</span>
                      </p>
                      {/* A generation still running when the post went out:
                          it would not be saved, so it can be stopped. */}
                      {isGenerating && mediaBusyHere && (
                        <button
                          type="button"
                          onClick={handleStopGeneration}
                          className="flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 text-sm font-semibold text-rose-600 transition-colors hover:bg-rose-500/20 dark:text-rose-400"
                        >
                          <CircleStop className="h-4 w-4" />
                          <span>Stop generating</span>
                        </button>
                      )}
                    </div>
                  ) : (
                  <>
                  {/* Describe the next image: where it is made from, then the
                      words for that source, directly under the image. */}
                  {!mediaBusyHere && (
                    <div className="space-y-3">
                      {/* What the next image is made from. Each source has its
                          own box below, so words typed for one never leak into
                          another. */}
                      {!mediaBusyHere && (
                        <div className="space-y-1.5">
                          <span
                            id="image-source-label"
                            className="text-foreground text-xs font-semibold"
                          >
                            Make it from
                          </span>
                          <div
                            role="radiogroup"
                            aria-labelledby="image-source-label"
                            className={`bg-surface-hover grid gap-1 rounded-lg p-1 ${
                              activePost.media?.id ? 'grid-cols-3' : 'grid-cols-2'
                            }`}
                          >
                            {(
                              [
                                {
                                  value: 'current',
                                  label: 'This image',
                                  Icon: WandSparkles,
                                  title: 'Enhance the current image, or say what to change in it'
                                },
                                {
                                  value: 'post',
                                  label: 'The post',
                                  Icon: FileText,
                                  title: 'A new image designed from the post, or from your own words'
                                },
                                {
                                  value: 'product',
                                  label: 'A product',
                                  Icon: ShoppingBag,
                                  title: 'A new image of a product, from its link or your description'
                                }
                              ] as const
                            )
                              .filter(o => o.value !== 'current' || activePost.media?.id)
                              .map(({ value, label, Icon, title }) => {
                                const active = madeFrom === value
                                return (
                                  <button
                                    key={value}
                                    type="button"
                                    role="radio"
                                    aria-checked={active}
                                    title={title}
                                    onClick={() => {
                                      setImageSource(value)
                                      setMediaError(null)
                                    }}
                                    className={`inline-flex h-8 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-xs transition-colors ${FOCUS_RING} ${
                                      active
                                        ? 'bg-surface text-foreground font-semibold shadow-xs'
                                        : 'text-muted hover:text-foreground'
                                    }`}
                                  >
                                    <Icon
                                      aria-hidden
                                      className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-accent' : ''}`}
                                    />
                                    <span className="truncate">{label}</span>
                                  </button>
                                )
                              })}
                          </div>
                        </div>
                      )}

                      {/* "This image": what to change in the current image, or
                          nothing, to enhance it as it is. Quick picks add the
                          common fixes to the instruction. */}
                      {!mediaBusyHere && madeFrom === 'current' && (
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <label
                              htmlFor="image-edit-prompt"
                              className="text-foreground block text-sm font-medium"
                            >
                              What should change?
                              <span
                                title="With nothing typed, the image is enhanced as it is"
                                className="text-muted text-[13px] font-normal"
                              >
                                {' '}
                                · Optional
                              </span>
                            </label>
                            {editPrompt && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditPrompt('')
                                  setMediaError(null)
                                }}
                                className="text-muted hover:text-foreground cursor-pointer text-xs font-medium"
                              >
                                Clear
                              </button>
                            )}
                          </div>
                          <TextArea
                            id="image-edit-prompt"
                            maxRows={8}
                            value={editPrompt}
                            onChange={e => setEditPrompt(e.target.value)}
                            // Enter does what the main button does; Shift+Enter
                            // starts a new line.
                            onKeyDown={e => {
                              if (
                                e.key !== 'Enter' ||
                                e.shiftKey ||
                                e.nativeEvent.isComposing
                              ) {
                                return
                              }
                              e.preventDefault()
                              if (isMediaLoading || mainButtonBlocked) return
                              void runMainImageAction()
                            }}
                            rows={2}
                            placeholder='e.g. Brighter light and a clean white background; keep the product exactly as it is'
                            aria-invalid={editPromptError !== null}
                            aria-describedby="image-edit-hint"
                            className="px-3 py-2.5"
                          />
                          {editPromptError && (
                            <p className="text-xs text-rose-600 dark:text-rose-400">
                              {editPromptError}
                            </p>
                          )}
                          <div
                            className="flex flex-wrap gap-1.5"
                            aria-label="Quick changes"
                            role="group"
                          >
                            {ENHANCE_SUGGESTIONS.map(suggestion => {
                              const added = editPrompt
                                .toLowerCase()
                                .includes(suggestion.instruction.toLowerCase())
                              return (
                                <button
                                  key={suggestion.label}
                                  type="button"
                                  disabled={added}
                                  onClick={() =>
                                    setEditPrompt(current =>
                                      withSuggestion(current, suggestion.instruction)
                                    )
                                  }
                                  title={`Adds “${suggestion.instruction}”`}
                                  className={`border-border bg-surface text-muted hover:text-foreground inline-flex h-7 cursor-pointer items-center rounded-full border px-2.5 text-xs transition-colors disabled:cursor-default disabled:opacity-50 ${FOCUS_RING}`}
                                >
                                  {added ? <Check aria-hidden className="mr-1 h-3 w-3" /> : null}
                                  {suggestion.label}
                                </button>
                              )
                            })}
                          </div>
                          <p id="image-edit-hint" className="text-muted text-xs leading-relaxed">
                            {editPrompt.trim()
                              ? 'Only what you ask for changes; the rest of the image stays as it is.'
                              : 'Nothing typed: Enhance image improves its light, colour and detail and changes nothing else.'}{' '}
                            It is resized to {activePlatform.name}’s shape.
                          </p>
                        </div>
                      )}

                      {/* "A product": its page (or a photo of it) and/or what it
                          is. The page's photos make the product look as it is. */}
                      {!mediaBusyHere && madeFrom === 'product' && (
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <label
                              htmlFor="image-product-link"
                              className="text-foreground block text-sm font-medium"
                            >
                              Product link
                              <span
                                title="A description alone is enough too"
                                className="text-muted text-[13px] font-normal"
                              >
                                {' '}
                                · Optional
                              </span>
                            </label>
                            {(productLink || productNotes) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setProductLink('')
                                  setProductNotes('')
                                  setMediaError(null)
                                }}
                                className="text-muted hover:text-foreground cursor-pointer text-xs font-medium"
                              >
                                Clear
                              </button>
                            )}
                          </div>
                          <TextField
                            id="image-product-link"
                            inputMode="url"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck={false}
                            value={productLink}
                            onChange={e => setProductLink(e.target.value)}
                            onKeyDown={e => {
                              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                              e.preventDefault()
                              if (isMediaLoading || mainButtonBlocked) return
                              void runMainImageAction()
                            }}
                            placeholder="https://yourshop.com/products/…"
                            aria-invalid={productLinkError !== null}
                            className="bg-surface px-3 py-2 text-sm"
                          />
                          {productLinkError && (
                            <p className="text-xs text-rose-600 dark:text-rose-400">
                              {productLinkError}
                            </p>
                          )}
                          <label
                            htmlFor="image-product-notes"
                            className="text-foreground block text-sm font-medium"
                          >
                            About the product and the picture
                            <span className="text-muted text-[13px] font-normal">
                              {' '}
                              · {productLink.trim() ? 'Optional' : 'Needed without a link'}
                            </span>
                          </label>
                          <TextArea
                            id="image-product-notes"
                            maxRows={8}
                            value={productNotes}
                            onChange={e => setProductNotes(e.target.value)}
                            onKeyDown={e => {
                              if (
                                e.key !== 'Enter' ||
                                e.shiftKey ||
                                e.nativeEvent.isComposing
                              ) {
                                return
                              }
                              e.preventDefault()
                              if (isMediaLoading || mainButtonBlocked) return
                              void runMainImageAction()
                            }}
                            rows={2}
                            placeholder="e.g. Our insulated steel bottle in matte black, on a desk beside a laptop, soft morning light"
                            aria-invalid={productNotesError !== null}
                            aria-describedby="image-product-hint"
                            className="px-3 py-2.5"
                          />
                          {productNotesError && (
                            <p className="text-xs text-rose-600 dark:text-rose-400">
                              {productNotesError}
                            </p>
                          )}
                          <p id="image-product-hint" className="text-muted text-xs leading-relaxed">
                            A link to the product’s page (or straight to its photo) lets the
                            image show the real product, using the page’s photos and details.
                            Some shops don’t allow this; describe the product instead.
                          </p>
                        </div>
                      )}

                      {/* Prompt-driven generation */}
                      {!mediaBusyHere && madeFrom === 'post' && (
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <label
                              htmlFor="image-prompt"
                              className="text-foreground block text-sm font-medium"
                            >
                              Describe the image
                              <span
                                title={
                                  referenceImage
                                    ? 'The reference is enough on its own'
                                    : 'With nothing typed, a new image is designed from the post'
                                }
                                className="text-muted text-[13px] font-normal"
                              >
                                {' '}
                                · Optional
                              </span>
                            </label>
                            {(imagePrompt || referenceImage) && (
                              <button
                                type="button"
                                onClick={clearPromptAndReference}
                                className="text-muted hover:text-foreground cursor-pointer text-xs font-medium"
                              >
                                Clear
                              </button>
                            )}
                          </div>
                          <TextArea
                            id="image-prompt"
                            maxRows={8}
                            value={imagePrompt}
                            onChange={e => setImagePrompt(e.target.value)}
                            onPaste={handleReferencePaste}
                            // Enter does what the main button does; Shift+Enter
                            // starts a new line.
                            onKeyDown={e => {
                              if (
                                e.key !== 'Enter' ||
                                e.shiftKey ||
                                e.nativeEvent.isComposing
                              ) {
                                return
                              }
                              e.preventDefault()
                              if (isMediaLoading || mainButtonBlocked) return
                              void (regenerateFromPost
                                ? handleGenerateFromPost()
                                : handleGenerateFromPrompt())
                            }}
                            rows={2}
                            placeholder={
                              referenceImage
                                ? 'e.g. Keep this layout, but about faster order approvals'
                                : 'e.g. A sales rep reviewing a quote with a customer on a warehouse floor, morning light'
                            }
                            aria-invalid={showPromptError}
                            aria-describedby={
                              showPromptError
                                ? 'image-prompt-error image-prompt-hint'
                                : 'image-prompt-hint'
                            }
                            // Grows with what is typed (and the placeholder), so a
                            // narrow panel never cuts the example off.
                            className="px-3 py-2.5"
                          />
                          {showPromptError && (
                            <p
                              id="image-prompt-error"
                              className="text-xs text-rose-600 dark:text-rose-400"
                            >
                              {promptError}
                            </p>
                          )}

                          {referenceImage && (
                            <div className="bg-surface-hover flex items-center gap-2.5 rounded-lg p-2">
                              <Image
                                src={referenceImage}
                                alt="Reference"
                                width={40}
                                height={40}
                                className="border-border h-10 w-10 shrink-0 rounded border object-cover"
                                unoptimized
                              />
                              <div className="min-w-0 flex-1">
                                <p className="text-foreground truncate text-xs font-medium">
                                  {referenceImageName}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={clearReferenceImage}
                                title="Remove reference image"
                                aria-label="Remove reference image"
                                className={`text-muted hover:text-foreground cursor-pointer rounded-md p-1 ${FOCUS_RING}`}
                              >
                                <X aria-hidden className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}

                          {/* The word count, and the ways to guide it with an image */}
                          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                            <span
                              id="image-prompt-hint"
                              className={`font-mono tabular-nums ${
                                countWords(imagePrompt) > IMAGE_PROMPT_MAX_WORDS
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-muted'
                              }`}
                            >
                              {countWords(imagePrompt)}/{IMAGE_PROMPT_MAX_WORDS}{' '}
                              words
                            </span>
                            {!referenceImage && (
                              <button
                                type="button"
                                onClick={() => referenceInputRef.current?.click()}
                                title="Attach an image: the new one is made from it and your words, not the post"
                                className="text-muted hover:text-foreground inline-flex cursor-pointer items-center gap-1.5 font-medium"
                              >
                                <Paperclip className="h-3.5 w-3.5" />
                                Attach image
                              </button>
                            )}
                          </div>

                          <input
                            ref={referenceInputRef}
                            type="file"
                            accept={REFERENCE_IMAGE_TYPES}
                            className="hidden"
                            onChange={e => {
                              const file = e.target.files?.[0]
                              if (file) loadReferenceImage(file)
                              // Reset so choosing the same file again still fires onChange.
                              e.target.value = ''
                            }}
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Generate / Change media: right after what to make, so the
                      panel reads top to bottom: look, describe, make. The main
                      button takes the spare width; when the panel is too
                      narrow for both labels, they wrap onto two full-width
                      rows instead of breaking a label. */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    {isGenerating && mediaBusyHere ? (
                      <button
                        type="button"
                        onClick={handleStopGeneration}
                        className="flex h-9 flex-[999_1_auto] cursor-pointer items-center justify-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 text-sm font-semibold whitespace-nowrap text-rose-600 transition-colors hover:bg-rose-500/20 dark:text-rose-400"
                      >
                        <CircleStop className="h-4 w-4" />
                        <span>Stop generating</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isMediaLoading || mainButtonBlocked}
                        onClick={() => void runMainImageAction()}
                        title={
                          madeFrom === 'post' && regenerateFromPost && isEditing
                            ? 'Save your edits first so the image matches the post'
                            : madeFrom === 'product' && productMissing
                              ? 'Paste the product’s link or describe the product'
                              : undefined
                        }
                        // Secondary: the page's one accent button is Approve.
                        className={`border-border bg-surface text-foreground hover:bg-surface-hover flex h-9 flex-[999_1_auto] cursor-pointer items-center justify-center gap-2 rounded-lg border px-3 text-sm font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
                      >
                        {mediaBusyHere ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : madeFrom === 'current' ? (
                          <WandSparkles className="h-4 w-4" />
                        ) : (
                          <Sparkles className="h-4 w-4" />
                        )}
                        <span>{mainImageLabel}</span>
                      </button>
                    )}

                    <div className="relative flex-[1_1_auto]">
                      <button
                        type="button"
                        disabled={isMediaLoading}
                        onClick={() => setMediaMenuOpen(!mediaMenuOpen)}
                        className="border-border hover:bg-surface-hover text-foreground flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 text-sm font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <span>Change media</span>
                        <ChevronDown className="text-muted h-4 w-4" />
                      </button>

                      {mediaMenuOpen && (
                        <div className="border-border bg-surface animate-in fade-in zoom-in-95 absolute right-0 z-20 mt-1 w-56 rounded-xl border py-1.5 text-sm shadow-xl duration-100">
                          <button
                            type="button"
                            onClick={() => {
                              setMediaMenuOpen(false)
                              setShowStockInput(true)
                              setShowCustomUrlInput(false)
                            }}
                            className="hover:bg-surface-hover text-foreground flex w-full cursor-pointer items-center gap-2 px-3.5 py-2 text-left"
                          >
                            <Search className="h-3.5 w-3.5 text-blue-500" />
                            <span>Find stock image</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setMediaMenuOpen(false)
                              setShowCustomUrlInput(true)
                              setShowStockInput(false)
                            }}
                            className="hover:bg-surface-hover text-foreground flex w-full cursor-pointer items-center gap-2 px-3.5 py-2 text-left"
                          >
                            <ExternalLink className="h-3.5 w-3.5 text-emerald-500" />
                            <span>Image from URL</span>
                          </button>
                          {/* Sets the image aside; deleting it is Remove,
                              under the image, which asks first. */}
                          {activePost.media && canGoTextOnly && (
                            <button
                              type="button"
                              disabled={pendingMediaFormat !== null}
                              onClick={() => {
                                setMediaMenuOpen(false)
                                void handleMediaFormatChange('text')
                              }}
                              className="border-border hover:bg-surface-hover text-foreground mt-1 flex w-full cursor-pointer items-center gap-2 border-t px-3.5 py-2 text-left disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <Type className="text-muted h-3.5 w-3.5" />
                              <span title="The image is kept for later">Text only</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Generation from the post's own text, the typed words
                        only as direction. With nothing typed, or a reference
                        attached, the main button already does this. */}
                  {!mediaBusyHere &&
                    madeFrom === 'post' &&
                    !guidedByReference &&
                    !regenerateFromPost && (
                      <div className="space-y-1">
                        <button
                          type="button"
                          disabled={isEditing || isMediaLoading}
                          onClick={handleGenerateFromPost}
                          title={
                            isEditing
                              ? 'Save your edits first so the image matches the post'
                              : 'Design an image from the post text instead'
                          }
                          className={`border-border text-foreground hover:bg-surface-hover flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
                        >
                          <FileText className="h-4 w-4" />
                          <span>Use post text</span>
                        </button>
                      </div>
                    )}

                  {/* Stock search input */}
                  {showStockInput && !mediaBusyHere && (
                    <div className="border-border space-y-2 border-t pt-4">
                      <label className="text-foreground block text-xs font-semibold">
                        Stock image
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={stockSearchQuery}
                          onChange={e => setStockSearchQuery(e.target.value)}
                          placeholder={`e.g. ${activePost.hook.slice(0, 35)}...`}
                          className={cn(FIELD_CLASS, 'bg-surface flex-1 px-2.5 py-1.5 text-xs')}
                          aria-invalid={
                            stockSearchQuery.trim().length > 0 &&
                            stockQueryError !== null
                          }
                          onKeyDown={e =>
                            e.key === 'Enter' &&
                            !stockQueryError &&
                            handleSearchStockMedia()
                          }
                        />
                        <button
                          type="button"
                          disabled={isMediaLoading || stockQueryError !== null}
                          onClick={handleSearchStockMedia}
                          className={`border-border bg-surface text-foreground hover:bg-surface-hover cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
                        >
                          Search
                        </button>
                      </div>
                      {stockSearchQuery.trim().length > 0 &&
                        stockQueryError && (
                          <p className="text-xs text-rose-600 dark:text-rose-400">
                            {stockQueryError}
                          </p>
                        )}
                    </div>
                  )}

                  {/* Custom URL input */}
                  {showCustomUrlInput && !mediaBusyHere && (
                    <div className="border-border space-y-2 border-t pt-4">
                      <label className="text-foreground block text-xs font-semibold">
                        Image URL
                      </label>
                      <div className="flex gap-2">
                        <TextField
                          inputMode="url"
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck={false}
                          value={customImageUrl}
                          onChange={e => setCustomImageUrl(e.target.value)}
                          placeholder="https://images.unsplash.com/..."
                          className="bg-surface flex-1 px-2.5 py-1.5 text-xs"
                          aria-invalid={
                            customImageUrl.trim().length > 0 &&
                            customUrlError !== null
                          }
                          onKeyDown={e => {
                            if (e.key !== 'Enter') return
                            e.preventDefault()
                            if (!customUrlError) handleApplyCustomUrl()
                          }}
                        />
                        <button
                          type="button"
                          disabled={isMediaLoading || customUrlError !== null}
                          onClick={handleApplyCustomUrl}
                          className={`border-border bg-surface text-foreground hover:bg-surface-hover cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
                        >
                          Apply
                        </button>
                      </div>
                      {customImageUrl.trim().length > 0 && customUrlError && (
                        <p className="text-xs text-rose-600 dark:text-rose-400">
                          {customUrlError}
                        </p>
                      )}
                    </div>
                  )}

                  {/* The look of the next image. An edit keeps its image's
                      look and a reference brings its own, so neither uses it. */}
                  {!mediaBusyHere && madeFrom !== 'current' && (
                    <div className="border-border space-y-1.5 border-t pt-4">
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          id="image-style-label"
                          className="text-foreground text-xs font-semibold"
                        >
                          Style
                        </span>
                        {imageStyle !== brand.style && !styleLocked && (
                          <button
                            type="button"
                            onClick={() => setImageStyle(brand.style)}
                            title={`Back to the Brand Theme’s ${imageStyleLabel(brand.style)}`}
                            className={`text-muted hover:text-foreground cursor-pointer rounded-md text-xs ${FOCUS_RING}`}
                          >
                            Reset
                          </button>
                        )}
                      </div>
                      <div
                        role="radiogroup"
                        aria-labelledby="image-style-label"
                        // Each style says what it is in its own tooltip.
                        title={
                          styleLocked
                            ? 'A reference image brings its own look'
                            : undefined
                        }
                        className="flex flex-wrap gap-1.5"
                      >
                        {IMAGE_STYLE_CHOICES.map(option => {
                          const active = imageStyle === option.value
                          const Icon = IMAGE_STYLE_ICONS[option.value]
                          return (
                            <button
                              key={option.value}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              title={option.description}
                              disabled={styleLocked}
                              onClick={() => setImageStyle(option.value)}
                              className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                                active
                                  ? 'border-accent bg-accent/10 text-foreground font-semibold'
                                  : 'border-border bg-surface text-muted hover:text-foreground'
                              }`}
                            >
                              <Icon
                                className={`h-3.5 w-3.5 ${active ? 'text-accent' : ''}`}
                              />
                              {option.label}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {/* Diagram type, background and website: set once and
                        rarely changed, so folded away until asked for. */}
                  {!mediaBusyHere && (
                    <button
                      type="button"
                      onClick={() => setShowAdvancedMedia(open => !open)}
                      aria-expanded={showAdvancedMedia}
                      className="border-border text-foreground/85 hover:text-foreground flex w-full cursor-pointer items-center justify-between gap-2 border-t pt-4 text-sm font-medium"
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <SlidersHorizontal className="h-4 w-4 shrink-0" />
                        <span className="truncate">Image options</span>
                      </span>
                      <ChevronDown
                        className={`text-muted h-4 w-4 shrink-0 transition-transform ${showAdvancedMedia ? 'rotate-180' : ''}`}
                      />
                    </button>
                  )}
                  {showAdvancedMedia && (
                    <>
                      {/* Background and website for every image, and for
                        minimal graphic design an optional diagram type; an
                        edit of the current image keeps its own. */}
                      {!mediaBusyHere && madeFrom !== 'current' && (
                        <div className="space-y-3">
                          {imageStyle === 'minimal_graphic' && (
                            <>
                              <div className="flex items-baseline justify-between">
                                <span
                                  id="diagram-type-label"
                                  className="text-foreground text-xs font-semibold"
                                >
                                  Diagram type
                                </span>
                                <span className="text-muted text-xs">Optional</span>
                              </div>
                              <div
                                role="radiogroup"
                                aria-labelledby="diagram-type-label"
                                className="flex flex-wrap gap-1.5"
                              >
                                {DIAGRAM_TYPE_OPTIONS.map(option => {
                                  const active = diagramType === option.value
                                  const Icon = option.icon
                                  return (
                                    <button
                                      key={option.label}
                                      type="button"
                                      role="radio"
                                      aria-checked={active}
                                      title={option.description}
                                      // A reference image sets the structure itself.
                                      disabled={Boolean(referenceImage)}
                                      onClick={() => setDiagramType(option.value)}
                                      className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                                        active
                                          ? 'border-accent bg-accent/10 text-foreground font-semibold'
                                          : 'border-border bg-surface text-muted hover:text-foreground'
                                      }`}
                                    >
                                      <Icon
                                        className={`h-3 w-3 ${active ? 'text-accent' : ''}`}
                                      />
                                      {option.label}
                                    </button>
                                  )
                                })}
                              </div>
                            </>
                          )}

                          <div
                            className={
                              imageStyle === 'minimal_graphic'
                                ? 'border-border space-y-3 border-t pt-3'
                                : 'space-y-3'
                            }
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                id="image-background-label"
                                className="text-foreground text-xs font-semibold"
                              >
                                Background
                              </span>
                              <div
                                role="radiogroup"
                                aria-labelledby="image-background-label"
                                className="flex flex-wrap justify-end gap-1.5"
                              >
                                {BACKGROUND_PATTERNS.map(pattern => {
                                  const active = imagePattern === pattern.value
                                  return (
                                    <button
                                      key={pattern.value}
                                      type="button"
                                      role="radio"
                                      aria-checked={active}
                                      // A reference image brings its own background.
                                      disabled={Boolean(referenceImage)}
                                      onClick={() =>
                                        !active &&
                                        handleSaveImageSettings({
                                          pattern: pattern.value,
                                          footer: savedFooter
                                        })
                                      }
                                      className={`inline-flex h-7 cursor-pointer items-center rounded-full border px-2.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                                        active
                                          ? 'border-accent bg-accent/10 text-foreground font-semibold'
                                          : 'border-border bg-surface text-muted hover:text-foreground'
                                      }`}
                                    >
                                      {pattern.label}
                                    </button>
                                  )
                                })}
                              </div>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <label
                                htmlFor="image-footer"
                                className="text-foreground shrink-0 text-xs font-semibold"
                              >
                                Website
                              </label>
                              <input
                                id="image-footer"
                                value={footerDraft}
                                maxLength={FOOTER_MAX_LENGTH}
                                placeholder={`e.g. ${brand.website || 'yourcompany.com'}`}
                                onChange={e => setFooterDraft(e.target.value)}
                                onBlur={() => {
                                  const footer = footerDraft.trim()
                                  setFooterDraft(footer)
                                  if (footer !== savedFooter)
                                    handleSaveImageSettings({
                                      pattern: imagePattern,
                                      footer
                                    })
                                }}
                                onKeyDown={e =>
                                  e.key === 'Enter' && e.currentTarget.blur()
                                }
                                className={cn(FIELD_CLASS, 'bg-surface w-44 px-2 py-1 text-xs')}
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Every generated image gets these; set on the Brand Theme page */}
                      {!mediaBusyHere && (
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            {brand.colors.map((color, i) => (
                              <span
                                key={`${i}-${color}`}
                                aria-hidden
                                className="border-border h-3 w-3 shrink-0 rounded-full border"
                                style={{ background: color }}
                              />
                            ))}
                          </span>
                          <Link
                            href={BRAND_THEME_PATH}
                            title={brandTitle}
                            className={`text-accent inline-flex shrink-0 items-center gap-1 rounded-md font-medium hover:underline ${FOCUS_RING}`}
                          >
                            <Palette className="h-3 w-3" />
                            Brand Theme
                          </Link>
                        </div>
                      )}
                    </>
                  )}
                  </>
                  )}
                </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** The text a reviewer edits on a post. */
interface PostDraft {
  hook: string
  body: string
  firstComment: string
  /** A video's caption and (YouTube) title; absent for other formats. */
  caption?: string
  title?: string
}

/** What the page reads and sets in the editor's buffer from outside it. */
interface PostTextEditorHandle {
  draft: PostDraft
  setHook: Dispatch<SetStateAction<string>>
}

/** The post editor's fields: the shared look, roomier and a size down. */
const POST_FIELD = cn(FIELD_CLASS, 'bg-surface-hover rounded-xl p-3 text-xs')

/**
 * The hook, body and first comment textareas, with the edit buffer they type
 * into. The buffer is kept here so a keystroke re-renders this, not the page.
 *
 * Keyed by post and by Regenerate/Restore, so another post or a whole new
 * text starts a fresh buffer; a save or hook swap keeps it. It stays mounted
 * while closed: closing it to look at the preview keeps the edits, and they
 * still count as unsaved.
 */
function PostTextEditor({
  ref,
  post,
  open,
  saving,
  onDirtyChange,
  onSave,
  onClose,
  lockedReason
}: {
  ref: Ref<PostTextEditorHandle>
  post: PostDetail
  open: boolean
  saving: boolean
  /** Set once the post went out (published or marked posted): Save is off. */
  lockedReason?: string | null
  /** Called when the buffer starts or stops differing from the saved post. */
  onDirtyChange: (dirty: boolean) => void
  onSave: (draft: PostDraft) => void
  onClose: () => void
}) {
  const savedHook = post.hook || ''
  const savedBody = post.body || ''
  const savedComment = post.firstComment || ''
  const formatId = formatOf(post.formatId)
  const spec = FORMATS[formatId]
  const isVideo = spec.structure === 'script'
  const hasTitle = isVideo && spec.platform === 'youtube'
  const savedCaption =
    typeof post.payload?.caption === 'string' ? post.payload.caption : ''
  const savedTitle =
    typeof post.payload?.title === 'string' ? post.payload.title : ''
  // Ties each label to its field.
  const fieldId = useId()
  const [hook, setHook] = useState(savedHook)
  const [body, setBody] = useState(savedBody)
  const [firstComment, setFirstComment] = useState(savedComment)
  const [caption, setCaption] = useState(savedCaption)
  const [title, setTitle] = useState(savedTitle)
  const current: PostDraft = {
    hook,
    body,
    firstComment,
    ...(isVideo ? { caption } : {}),
    ...(hasTitle ? { title } : {})
  }

  useImperativeHandle(
    ref,
    () => ({ draft: current, setHook }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hook, body, firstComment, caption, title]
  )

  // The page only re-renders when this flips, not on every keystroke. Also
  // flips without typing: a save or hook swap changes the saved post.
  const dirty =
    hook !== savedHook ||
    body !== savedBody ||
    firstComment !== savedComment ||
    (isVideo && caption !== savedCaption) ||
    (hasTitle && title !== savedTitle)
  const labels =
    spec.structure === 'script'
      ? {
          hook: 'Opening line (spoken)',
          body: 'Rest of the script, one shot per paragraph'
        }
      : spec.structure === 'thread'
        ? {
            hook: 'First post',
            body: 'Other posts, separated by a line with ---'
          }
        : { hook: 'Opening Hook', body: 'Body' }
  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])

  const discard = () => {
    setHook(savedHook)
    setBody(savedBody)
    setFirstComment(savedComment)
    setCaption(savedCaption)
    setTitle(savedTitle)
    onClose()
  }

  if (!open) return null

  return (
    <div className="border-border bg-surface space-y-4 rounded-2xl border p-6 shadow-xs">
      <div className="flex items-center justify-between">
        <span className="text-foreground text-sm font-semibold">Edit text</span>
        <span
          className="text-muted text-xs tabular-nums"
          title={
            spec.limits.foldChars
              ? `Hook length; the feed folds at about ${spec.limits.foldChars}`
              : 'Hook length'
          }
        >
          {spec.limits.foldChars
            ? `${hook.length} / ${spec.limits.foldChars}`
            : hook.length}
        </span>
      </div>
      <div>
        <label
          htmlFor={`${fieldId}-hook`}
          className="text-muted mb-1 block text-xs font-medium"
        >
          {labels.hook}
        </label>
        <TextArea
          id={`${fieldId}-hook`}
          value={hook}
          onChange={e => setHook(e.target.value)}
          rows={3}
          className={POST_FIELD}
        />
      </div>
      <div>
        <label
          htmlFor={`${fieldId}-body`}
          className="text-muted mb-1 block text-xs font-medium"
        >
          {labels.body}
        </label>
        <TextArea
          id={`${fieldId}-body`}
          value={body}
          onChange={e => setBody(e.target.value)}
          rows={8}
          maxRows={24}
          className={cn(POST_FIELD, 'font-mono')}
        />
      </div>
      <div>
        <label
          htmlFor={`${fieldId}-comment`}
          className="text-muted mb-1 block text-xs font-medium"
        >
          {spec.commentLabel}
        </label>
        <TextArea
          id={`${fieldId}-comment`}
          value={firstComment}
          onChange={e => setFirstComment(e.target.value)}
          rows={2}
          className={POST_FIELD}
        />
      </div>
      {hasTitle && (
        <div>
          <label
            htmlFor={`${fieldId}-title`}
            className="text-muted mb-1 block text-xs font-medium"
          >
            Title ({title.length}/100)
          </label>
          <TextField
            id={`${fieldId}-title`}
            value={title}
            onChange={e => setTitle(e.target.value)}
            className={POST_FIELD}
          />
        </div>
      )}
      {isVideo && (
        <div>
          <label
            htmlFor={`${fieldId}-caption`}
            className="text-muted mb-1 block text-xs font-medium"
          >
            Caption
          </label>
          <TextArea
            id={`${fieldId}-caption`}
            value={caption}
            onChange={e => setCaption(e.target.value)}
            rows={3}
            className={POST_FIELD}
          />
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        {/* Went out while open: the edits can no longer be saved. */}
        {lockedReason && (
          <span className="text-muted mr-auto text-xs">{lockedReason}.</span>
        )}
        <button
          type="button"
          onClick={discard}
          className={`text-muted hover:text-foreground h-8 cursor-pointer rounded-lg px-3 text-[13px] font-medium ${FOCUS_RING}`}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onSave(current)}
          disabled={saving || Boolean(lockedReason)}
          title={lockedReason ? `${lockedReason}, so edits can’t be saved` : undefined}
          className={buttonClassName({
            variant: 'secondary',
            size: 'sm',
            className: `font-semibold ${FOCUS_RING}`
          })}
        >
          {saving && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}
          Save
        </button>
      </div>
    </div>
  )
}
