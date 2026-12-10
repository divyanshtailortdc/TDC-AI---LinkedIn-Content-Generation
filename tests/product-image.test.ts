import assert from 'node:assert'
import { describe, it } from 'node:test'
import { buildPrompt as buildReviewPrompt } from '../src/lib/ai/skills/image-review/prompt'
import { SHAPE_SIZES } from '../src/lib/media/canvas/spec'
import {
  ENHANCE_SUGGESTIONS,
  validateProductLink,
  withSuggestion
} from '../src/lib/media/image-input'
import {
  PRODUCT_DESCRIPTION_MAX_CHARS,
  productPageIsUsable,
  readProductPage,
  shortenDescription
} from '../src/lib/media/product-page'
import {
  buildProductPrompt,
  DEFAULT_ENHANCE_INSTRUCTION
} from '../src/lib/media/reference-prompt'

const PAGE = 'https://shop.example.com/products/trail-bottle'

describe('a product read from its page', () => {
  it('prefers the structured product: name, brand, description and only its own photos', () => {
    const html = `<html><head>
      <title>Trail Bottle | Example Shop</title>
      <meta property="og:title" content="Shop the Trail Bottle">
      <meta property="og:image" content="https://cdn.example.com/share-banner.jpg">
      <script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'WebSite', name: 'Example Shop' },
          {
            '@type': ['Product'],
            name: 'Trail Bottle 750 ml',
            brand: { '@type': 'Brand', name: 'Northwind' },
            description: '<p>Double-walled steel keeps drinks cold for 24 hours.</p>',
            image: [
              '/images/bottle-front.jpg',
              { '@type': 'ImageObject', url: 'https://cdn.example.com/bottle-side.jpg' }
            ]
          }
        ]
      })}</script>
    </head><body></body></html>`
    const page = readProductPage(html, PAGE)
    assert.strictEqual(page.name, 'Trail Bottle 750 ml')
    assert.strictEqual(page.brand, 'Northwind')
    assert.strictEqual(page.description, 'Double-walled steel keeps drinks cold for 24 hours.')
    // The share banner is left out: the product's own photos are listed.
    assert.deepStrictEqual(page.images, [
      'https://shop.example.com/images/bottle-front.jpg',
      'https://cdn.example.com/bottle-side.jpg'
    ])
    assert.ok(productPageIsUsable(page))
  })

  it('falls back to what the page shows when shared, without data: or duplicate images', () => {
    const html = `<html><head>
      <meta property="og:title" content="Linen Shirt">
      <meta name="description" content="Breathable linen, cut for summer.">
      <meta property="og:image" content="https://cdn.example.com/shirt.jpg">
      <meta name="twitter:image" content="https://cdn.example.com/shirt.jpg">
      <link rel="image_src" href="data:image/png;base64,AAAA">
      <script type="application/ld+json">{ not json</script>
    </head></html>`
    const page = readProductPage(html, PAGE)
    assert.strictEqual(page.name, 'Linen Shirt')
    assert.strictEqual(page.brand, '')
    assert.strictEqual(page.description, 'Breathable linen, cut for summer.')
    assert.deepStrictEqual(page.images, ['https://cdn.example.com/shirt.jpg'])
  })

  it('reports a page with nothing to make an image from', () => {
    const page = readProductPage('<html><body><div id="app"></div></body></html>', PAGE)
    assert.strictEqual(productPageIsUsable(page), false)
  })

  it('cuts a long description at a sentence end', () => {
    const long = `${'A sentence about the product. '.repeat(40)}`
    const short = shortenDescription(long)
    assert.ok(short.length <= PRODUCT_DESCRIPTION_MAX_CHARS)
    assert.ok(short.endsWith('.'))
  })
})

describe('the product image prompt', () => {
  const product = { name: 'Trail Bottle', brand: 'Northwind', description: 'Keeps drinks cold.' }

  it('pins the real product to its attached photos and keeps the brand colours off it', () => {
    const prompt = buildProductPrompt({
      product,
      direction: '',
      photoCount: 2,
      lookCount: 0,
      target: SHAPE_SIZES['4:5']
    })
    assert.match(prompt, /a tall 4:5 portrait image/)
    assert.match(prompt, /Name: Trail Bottle\./)
    assert.match(prompt, /Made by: Northwind\./)
    assert.match(prompt, /The first 2 attached images show the real product/)
    assert.match(prompt, /Do not redesign, recolour/)
    assert.match(prompt, /clear hero/)
    assert.match(prompt, /palette given below is for the setting only/)
    assert.match(prompt, /Props and the setting carry no readable lettering/)
  })

  it("quotes the reviewer's direction so it is not drawn as lettering", () => {
    const prompt = buildProductPrompt({
      product: { name: '', brand: '', description: '' },
      direction: 'A black bottle on a hiking trail at dawn',
      photoCount: 0,
      lookCount: 0,
      target: SHAPE_SIZES['1.91:1']
    })
    assert.match(prompt, /Follow this direction: "A black bottle on a hiking trail at dawn"\./)
    assert.match(prompt, /not text to place in the image/)
    assert.match(prompt, /No photo of the product is attached/)
    assert.doesNotMatch(prompt, /THE PRODUCT/)
  })

  it("follows the account's example posts after the photos", () => {
    const prompt = buildProductPrompt({
      product,
      direction: '',
      photoCount: 1,
      lookCount: 2,
      target: SHAPE_SIZES['1.91:1']
    })
    assert.match(prompt, /The first attached image shows the real product/)
    assert.match(prompt, /The last 2 attached images are posts from this account/)
  })
})

describe('enhancing the current image', () => {
  it('has a default that keeps the content as it is', () => {
    assert.match(DEFAULT_ENHANCE_INSTRUCTION, /Keep the subject/)
  })

  it('adds a quick pick once, after what is typed', () => {
    const light = ENHANCE_SUGGESTIONS[0].instruction
    assert.strictEqual(withSuggestion('', light), light)
    assert.strictEqual(withSuggestion('warmer tones.', light), `warmer tones, ${light}`)
    assert.strictEqual(withSuggestion(`warmer tones, ${light}`, light), `warmer tones, ${light}`)
  })
})

describe('a product link', () => {
  it('may be empty, but must be a full http(s) link', () => {
    assert.strictEqual(validateProductLink(''), null)
    assert.strictEqual(validateProductLink(PAGE), null)
    assert.match(validateProductLink('shop.example.com/x') ?? '', /full link/)
    assert.match(validateProductLink('ftp://shop.example.com/x') ?? '', /http or https/)
  })
})

describe('the image check with what the image was made from', () => {
  const base = { postText: 'A post.', concept: 'The bottle.', headline: '' }

  it('allows the lettering an edited image already had', () => {
    const prompt = buildReviewPrompt({
      ...base,
      source: { data: new Uint8Array(), mediaType: 'image/jpeg', kind: 'edit' }
    })
    assert.match(prompt, /Check the first attached image/)
    assert.match(prompt, /SOURCE IMAGE/)
    assert.match(prompt, /Only what the section below allows/)
    assert.doesNotMatch(prompt, /None\. Any lettering at all is unintended/)
  })

  it("allows the product's own labels, but not new ones", () => {
    const prompt = buildReviewPrompt({
      ...base,
      source: { data: new Uint8Array(), mediaType: 'image/jpeg', kind: 'product' }
    })
    assert.match(prompt, /PRODUCT PHOTO/)
    assert.match(prompt, /List any that were changed, garbled or misspelt/)
  })

  it('is unchanged without one', () => {
    const prompt = buildReviewPrompt(base)
    assert.match(prompt, /None\. Any lettering at all is unintended/)
    assert.doesNotMatch(prompt, /SOURCE IMAGE|PRODUCT PHOTO/)
  })
})
