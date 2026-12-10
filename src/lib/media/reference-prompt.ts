/**
 * The words that ask the image model for a platform's shape, and the prompt
 * for an image made from an uploaded reference. Pure, so they are testable
 * without the image models.
 */

/** "a wide 1.91:1 landscape" for 2048x1072; the shapes the canvas draws at. */
export function shapeWords(size: { width: number; height: number }): string {
  const ratio = size.width / size.height
  return ratio > 1.85
    ? 'a wide 1.91:1 landscape'
    : ratio > 1.3
      ? 'a wide 16:9 landscape'
      : ratio > 0.9
        ? 'a square 1:1'
        : 'a tall 4:5 portrait'
}

/**
 * A new image made from an uploaded reference alone: its layout, composition
 * and style, with the reviewer's direction when there is one; never the post.
 * As in the edit prompt, the direction is quoted so the model reads it as an
 * instruction, not as lettering to draw.
 */
export function buildReferencePrompt(
  direction: string,
  target: { width: number; height: number }
): string {
  return [
    'Create a new image based on the provided reference image.',
    direction
      ? `Follow this direction: "${direction}". That quoted direction describes the image; it is not text to place in it.`
      : 'Recreate it as a clean, polished, high-quality image.',
    'Keep the reference’s layout, composition, structure and visual style, except where the direction changes them.',
    'Add new lettering only where the direction gives the exact words in quotation marks, and reproduce any text you keep from the reference with its original wording and spelling.',
    // The platform's shape, not the reference's: a landscape reference for an
    // Instagram post is rearranged into the portrait frame.
    `The output is ${shapeWords(target)} image. Arrange the reference’s elements to fill that frame naturally:`,
    'keep the main subject whole and undistorted, and never stretch or crop it.'
  ].join(' ')
}

/**
 * What "Enhance" asks of the post's current image when nothing is typed: a
 * general clean-up that leaves the photo's content as it is.
 */
export const DEFAULT_ENHANCE_INSTRUCTION =
  'Enhance this image so it looks professionally shot and ready to post: better lighting and exposure, balanced natural colour, crisper detail and less visual noise. Keep the subject, its shape, colours, labels and any text, and the composition as they are.'

/** What is known about a product an image is made of. */
export interface ProductFacts {
  name: string
  brand: string
  description: string
}

/**
 * A new image of a product, from its page (name, maker, description and real
 * photos) and/or the reviewer's description. The photos, attached first, pin
 * what the product looks like; the reviewer's words are quoted, as in the edit
 * prompt, so they are read as direction rather than lettering. Example posts
 * the look follows (Like my posts) come after the photos.
 */
export function buildProductPrompt(options: {
  product: ProductFacts
  /** The reviewer's words: what the product is, and the picture they want. */
  direction: string
  /** Photos of the real product attached first. */
  photoCount: number
  /** The account's example posts attached after the photos, as the look. */
  lookCount: number
  target: { width: number; height: number }
}): string {
  const { product, photoCount, lookCount } = options
  const direction = options.direction.trim()
  const facts = [
    product.name && `Name: ${product.name}.`,
    product.brand && `Made by: ${product.brand}.`,
    product.description && `About it: ${product.description}`
  ].filter(Boolean)
  const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

  const lines = [
    `Create ${shapeWords(options.target)} image for a social media post that shows off a product.`
  ]
  if (facts.length > 0) {
    lines.push(`THE PRODUCT (from its web page)\n${facts.join('\n')}`)
  }
  lines.push(
    direction
      ? `Follow this direction: "${direction}". That quoted direction describes the product and the picture; it is not text to place in the image.`
      : 'Show the product as the clear hero in a clean, attractive setting that suits what it is and who uses it: well lit, uncluttered and believable.'
  )
  lines.push(
    photoCount > 0
      ? `The first ${plural(photoCount, 'attached image shows', `${photoCount} attached images show`)} the real product. Reproduce it faithfully: the same shape, proportions, colours, materials and finish, with its printed labels, logos and lettering exactly as they appear. Do not redesign, recolour, simplify or add to the product. Take only the product from ${plural(photoCount, 'that photo', 'those photos')}, not ${plural(photoCount, 'its', 'their')} background, props, people, price tags, badges or any text around it.`
      : 'No photo of the product is attached: show it as described, plainly and believably, with no readable brand name, logo or label on it.'
  )
  if (lookCount > 0) {
    lines.push(
      `${plural(lookCount, 'The last attached image is a post', `The last ${lookCount} attached images are posts`)} from this account: unless the direction asks for another look, make the image in ${plural(lookCount, 'its', 'their')} style (the same kind of image, layout, colours and finish), but do not copy ${plural(lookCount, 'its', 'their')} words, numbers, people, products or logos.`
    )
  }
  lines.push(
    'Add no lettering of your own: no headline, caption, price, badge or call to action, except words the direction gives in quotation marks.',
    // Seen live: a bookcase styled with books whose spines carried made-up titles.
    'Props and the setting carry no readable lettering: books, packaging, screens and signs around the product are plain, turned away or softly out of focus.',
    'Keep the product whole, undistorted and in sharp focus, with nothing important cut off at the edges.',
    'Any colour palette given below is for the setting only: the product keeps its own real colours.'
  )
  return lines.join('\n\n')
}
