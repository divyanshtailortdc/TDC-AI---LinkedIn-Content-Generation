import { imageStyleLabel } from '@/lib/brand/theme'
import type { ReviewImageInput } from './schema'

/** What each style should look like, for judging matchesStyle. */
const STYLE_LOOKS = {
  photorealistic:
    'a real photograph a professional could have taken: natural light, real materials and textures, believable people and proportions',
  '3d_render':
    'a polished 3D render with realistic materials and studio lighting',
  illustration: 'a flat editorial illustration',
  minimal_graphic: 'a minimal flat graphic design'
} as const

export const INSTRUCTIONS =
  'You check AI-generated images before they are published with a social media post. You read every letter exactly as it is drawn and report problems plainly. Never assume text is correct because it was intended: image models misspell words and invent lettering.'

export function buildPrompt(
  input: Omit<ReviewImageInput, 'image' | 'mediaType' | 'abortSignal'>
): string {
  const headline = input.headline.trim()
  const reference = input.reference
    ? `

REFERENCE IMAGE
The second attached image is a reference the reviewer chose. The first image was meant to take only its arrangement and drawing style, and to show none of its objects, props, devices, icons, people or wording.${
        input.brand?.trim()
          ? ' Its colours were to be replaced by the brand colours above.'
          : ''
      } Check only the first image against the rules; the reference is for comparison.`
    : ''
  // What it was made from, and should keep: only with no reference.
  const source = input.reference ? undefined : input.source?.kind
  const sourceSection =
    source === 'edit'
      ? `

SOURCE IMAGE
The second attached image is the image the first was edited from. Lettering, labels, logos and brand names already in it are expected in the first image when they keep the same wording: do not list those as unintended text or as brand marks. List only lettering or marks that are new, or that were changed, garbled or misspelt in the edit. Check only the first image; the source is for comparison.`
      : source === 'product'
        ? `

PRODUCT PHOTO
The second attached image is a photo of the real product the first image shows. The product's own printed labels, logos and brand names are expected in the first image when they match the photo: do not list those as unintended text or as brand marks. List any that were changed, garbled or misspelt, and any other lettering or marks. Check only the first image; the photo is for comparison.`
        : ''
  return `Check the ${input.reference || source ? 'first ' : ''}attached image, generated for the social media post below.

THE POST
"""
${input.postText.trim()}
"""

WHAT THE IMAGE WAS MEANT TO SHOW
${input.concept.trim()}

LETTERING ALLOWED
${
  headline
    ? `Only the headline "${headline}", spelled exactly like that${source ? ', and what the section below allows' : ''}. Any other lettering is unintended.`
    : source
      ? 'Only what the section below allows. Any other lettering is unintended.'
      : 'None. Any lettering at all is unintended.'
}

BRAND
${input.brand?.trim() || 'No brand colours were set.'}${reference}${sourceSection}
${
  input.style
    ? `
INTENDED STYLE
${imageStyleLabel(input.style)}: it should look like ${STYLE_LOOKS[input.style]}. Say whether it does, and list any flaws that give it away as generated.
`
    : ''
}
${
  input.logoCorner
    ? `The brand's real logo has been laid over the ${input.logoCorner} corner. That logo is expected: do not list its lettering as unintended text or as a brand mark. Say whether it overlaps or hides part of the headline, a face or a key object. ${source ? 'Apart from what the section above allows, any' : 'Any'} other logo, emblem, wordmark, brand or company name drawn anywhere else is a defect, however plausible it looks.`
    : source
      ? "Apart from what the section above allows, any logo, emblem, wordmark, brand or company name drawn in the image is a defect, however plausible it looks."
      : "The brand's real logo is added by code after this check, so any logo, emblem, wordmark, brand or company name already drawn in the image is a defect, however plausible it looks."
}

Transcribe all the text you can see, letter by letter.`
}
