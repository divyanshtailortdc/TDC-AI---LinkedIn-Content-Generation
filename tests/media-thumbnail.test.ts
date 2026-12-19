import assert from 'node:assert'
import { describe, it } from 'node:test'
import sharp from 'sharp'
import {
  imageVersionOf,
  renderThumbnail,
  THUMBNAIL_WIDTH,
  thumbnailUrlOf
} from '../src/lib/media/media-image'

const MEDIA_ID = '2639c72b-e509-41ab-a151-aad23ef763f0'

describe('post image thumbnails', () => {
  it('links a stored image to its small copy, versioned by its key', () => {
    const url = thumbnailUrlOf(MEDIA_ID, 'storage://drafts/a/one.png')
    assert.strictEqual(
      url,
      `/api/media/${MEDIA_ID}/thumb?v=${imageVersionOf('storage://drafts/a/one.png')}`
    )
    // A new picture is a new key, so a new link the browser has not kept.
    assert.notStrictEqual(url, thumbnailUrlOf(MEDIA_ID, 'storage://drafts/a/two.png'))
  })

  it('never offers one for a link to another site (the server would fetch it)', async () => {
    assert.strictEqual(thumbnailUrlOf(MEDIA_ID, 'https://images.example.com/a.png'), null)
    assert.strictEqual(thumbnailUrlOf(MEDIA_ID, 'http://169.254.169.254/latest'), null)
    // Nothing is read for a link, either.
    assert.strictEqual(await renderThumbnail('https://images.example.com/a.png'), null)
  })

  it('makes an inline picture small, as WebP', async () => {
    const png = await sharp({
      create: { width: 1600, height: 900, channels: 3, background: '#159bb2' }
    })
      .png()
      .toBuffer()
    const value = `data:image/png;base64,${png.toString('base64')}`
    assert.ok(thumbnailUrlOf(MEDIA_ID, value)?.startsWith(`/api/media/${MEDIA_ID}/thumb?v=`))
    const thumbnail = await renderThumbnail(value)
    assert.ok(thumbnail)
    const meta = await sharp(thumbnail).metadata()
    assert.strictEqual(meta.format, 'webp')
    assert.strictEqual(meta.width, THUMBNAIL_WIDTH)
    assert.ok(thumbnail.length < png.length)
  })
})

