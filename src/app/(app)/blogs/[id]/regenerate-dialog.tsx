'use client'

import { SkillPicker } from '@/components/skills/skill-picker'
import { TextArea } from '@/components/ui/field'
import { sameEntries } from '@/lib/blogs/author-sources'
import { BLOG_LIMITS } from '@/lib/blogs/types'
import type { SkillUse } from '@/lib/skill-library'
import { useId, useState } from 'react'
import { SourceListInput } from '../source-list-input'
import { BlogDialog } from './blog-dialog'

/**
 * Asks what a new version of the whole blog should change, its reference
 * links and websites to search, whether to research again, and, with
 * unsaved changes, whether to save them first.
 */
export function RegenerateDialog({
  dirty,
  researchOn,
  hasImage,
  referenceLinks: initialLinks,
  sourceSites: initialSites,
  skillsUsed,
  skillIds: initialSkillIds,
  goalId,
  onCancel,
  onConfirm
}: {
  dirty: boolean
  /** The brief had web research on: offer to research again. */
  researchOn: boolean
  /** The blog has pictures (featured or in sections): offer new ones (off: they are kept). */
  hasImage: boolean
  /** The brief's reference links and websites, to change for this version. */
  referenceLinks: string[]
  sourceSites: string[]
  /** The skills the current text was written with: ticked at first. */
  skillsUsed: SkillUse[] | null
  /** The skills picked for the blog, when some were: ticked at first instead. */
  skillIds?: string[] | null
  /** The blog's goal: the skills it adds are used whatever is ticked. */
  goalId?: string | null
  onCancel: () => void
  /** Resolves true once the new version has started. */
  onConfirm: (choice: {
    instruction: string
    researchAgain: boolean
    newImage: boolean
    saveFirst: boolean
    referenceLinks: string[]
    sourceSites: string[]
    /** Null when the skills were left as they were. */
    skillIds: string[] | null
  }) => Promise<boolean>
}) {
  const [instruction, setInstruction] = useState('')
  const [researchAgain, setResearchAgain] = useState(false)
  const [newImage, setNewImage] = useState(false)
  const [saveFirst, setSaveFirst] = useState(true)
  const [pending, setPending] = useState(false)
  const [links, setLinks] = useState(initialLinks)
  const [sites, setSites] = useState(initialSites)
  const [skillIds, setSkillIds] = useState<string[] | null>(null)
  const instructionId = useId()
  const linksId = useId()
  const sitesId = useId()
  // New websites need new research; it is done, whatever the box says.
  const sitesChanged = researchOn && !sameEntries(sites, initialSites)

  return (
    <BlogDialog
      title="Write a new version"
      description="Say what to change and the current text is revised to make that change, keeping the rest. Leave it empty for a fresh take written from the brief. The current text is kept as an earlier version, so you can go back to it."
      confirmLabel="Regenerate"
      pending={pending}
      onCancel={onCancel}
      onConfirm={async () => {
        setPending(true)
        const started = await onConfirm({
          instruction,
          researchAgain: researchAgain || sitesChanged,
          newImage,
          saveFirst,
          referenceLinks: links,
          sourceSites: sites,
          skillIds
        })
        setPending(false)
        if (started) onCancel()
      }}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor={instructionId}
            className="text-foreground text-sm font-medium"
          >
            What should change? (optional)
          </label>
          <TextArea
            id={instructionId}
            rows={3}
            maxRows={10}
            autoFocus
            maxLength={BLOG_LIMITS.instructions}
            value={instruction}
            onChange={event => setInstruction(event.target.value)}
            placeholder="e.g. Add a table under every H2 heading, and end with a checklist."
          />
        </div>
        <SkillPicker
          target={{ contentTypes: ['blog'], platforms: [] }}
          value={skillIds}
          onChange={setSkillIds}
          usedBefore={skillsUsed}
          initial={initialSkillIds}
          goalIds={goalId ? [goalId] : []}
          disabled={pending}
        />
        <div className="space-y-1.5">
          <label htmlFor={linksId} className="text-foreground text-sm font-medium">
            Reference links
          </label>
          <SourceListInput
            id={linksId}
            kind="link"
            value={links}
            onChange={setLinks}
          />
          <p className="text-muted text-xs">
            Pages to read and cite. Changed links are read again; the other
            sources stay.
          </p>
        </div>
        {researchOn && (
          <div className="space-y-1.5">
            <label htmlFor={sitesId} className="text-foreground text-sm font-medium">
              Websites to search
            </label>
            <SourceListInput
              id={sitesId}
              kind="site"
              value={sites}
              onChange={setSites}
            />
            {sitesChanged && (
              <p className="text-muted text-xs">
                The websites changed, so it researches the web again.
              </p>
            )}
          </div>
        )}
        {researchOn && (
          <label className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              checked={researchAgain || sitesChanged}
              disabled={sitesChanged}
              onChange={event => setResearchAgain(event.target.checked)}
              className="mt-0.5 accent-[var(--brand)]"
            />
            <span>
              <span className="text-foreground font-medium">
                Research the web again
              </span>
              <span className="text-muted block text-xs">
                Off: it reuses the sources it found last time (faster and
                cheaper).
              </span>
            </span>
          </label>
        )}
        {hasImage && (
          <label className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              checked={newImage}
              onChange={event => setNewImage(event.target.checked)}
              className="mt-0.5 accent-[var(--brand)]"
            />
            <span>
              <span className="text-foreground font-medium">
                Make new pictures
              </span>
              <span className="text-muted block text-xs">
                Off: the featured image and section pictures stay, moved to the matching sections (new ones cost about $0.06-0.17 each). Pictures you uploaded always stay.
              </span>
            </span>
          </label>
        )}
        {dirty && (
          <label className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              checked={saveFirst}
              onChange={event => setSaveFirst(event.target.checked)}
              className="mt-0.5 accent-[var(--brand)]"
            />
            <span>
              <span className="text-foreground font-medium">
                Save my unsaved changes first
              </span>
              <span className="text-muted block text-xs">
                They are kept as an earlier version. Off: they are discarded.
              </span>
            </span>
          </label>
        )}
      </div>
    </BlogDialog>
  )
}
