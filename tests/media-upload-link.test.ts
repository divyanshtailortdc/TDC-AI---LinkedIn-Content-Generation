import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  linkStatusProblem,
  pageMediaLinks,
  platformPageName,
  platformPageProblem
} from '../src/lib/media-upload/link'

describe('media shared as a link', () => {
  it('knows a social platform’s post pages, not their file hosts', () => {
    assert.equal(platformPageName('https://www.linkedin.com/posts/a_b-activity-1-x'), 'LinkedIn')
    assert.equal(platformPageName('https://instagram.com/reel/abc/'), 'Instagram')
    assert.equal(platformPageName('https://youtu.be/dQw4w9WgXcQ'), 'YouTube')
    assert.equal(platformPageName('https://vm.tiktok.com/ZM123/'), 'TikTok')
    assert.equal(platformPageName('https://x.com/a/status/1'), 'X')
    assert.equal(platformPageName('https://media.licdn.com/dms/image/abc.jpg'), null)
    assert.equal(platformPageName('https://example.com/photo.jpg'), null)
    assert.equal(platformPageName('not a link'), null)
    assert.match(platformPageProblem('Instagram'), /upload it here/)
  })

  it('says what a refusal means instead of a bare status', () => {
    assert.match(linkStatusProblem(403), /refused to share the file \(403\).*upload it here/)
    assert.match(linkStatusProblem(401), /refused/)
    assert.match(linkStatusProblem(404), /Nothing was found/)
    assert.match(linkStatusProblem(429), /Try again in a minute/)
    assert.match(linkStatusProblem(503), /had a problem/)
    assert.match(linkStatusProblem(418), /answered 418/)
  })

  it('reads the image or video a page offers when shared, best first', () => {
    const html = `<html><head>
      <meta property="og:image" content="/img/cover.jpg">
      <meta name="twitter:image" content="https://cdn.example.com/card.png">
      <meta property="og:video" content="https://example.com/embed/player">
      <meta property="og:video:secure_url" content="https://cdn.example.com/clip.mp4?x=1">
      <meta property="og:image" content="javascript:alert(1)">
    </head><body></body></html>`
    assert.deepStrictEqual(pageMediaLinks(html, 'https://example.com/story/1'), [
      'https://cdn.example.com/clip.mp4?x=1',
      'https://example.com/img/cover.jpg',
      'https://cdn.example.com/card.png'
    ])
  })

  it('takes a video named by its declared type and dedupes', () => {
    const html = `<meta property="og:video:type" content="video/mp4">
      <meta property="og:video" content="https://cdn.example.com/stream">
      <meta property="og:image" content="https://cdn.example.com/a.jpg">
      <meta property="og:image:secure_url" content="https://cdn.example.com/a.jpg">`
    assert.deepStrictEqual(pageMediaLinks(html, 'https://example.com/'), [
      'https://cdn.example.com/stream',
      'https://cdn.example.com/a.jpg'
    ])
    assert.deepStrictEqual(pageMediaLinks('<p>no tags</p>', 'https://example.com/'), [])
  })
})
