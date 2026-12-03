import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  fileNameFromDisposition,
  mediaTypeFromName,
  resolveSharedLink
} from '../src/lib/media-upload/shared-link'

const fetchUrl = (link: string) => {
  const resolved = resolveSharedLink(link)
  assert.equal(resolved.kind, 'fetch', JSON.stringify(resolved))
  return resolved.kind === 'fetch' ? resolved : null!
}

describe('resolveSharedLink', () => {
  it('turns Google Drive file links into the download address', () => {
    const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345'
    for (const link of [
      `https://drive.google.com/file/d/${id}/view?usp=sharing`,
      `https://drive.google.com/file/u/0/d/${id}/view`,
      `https://drive.google.com/open?id=${id}`,
      `https://drive.google.com/uc?id=${id}&export=download`,
      `drive.google.com/file/d/${id}/view`
    ]) {
      const resolved = fetchUrl(link)
      assert.equal(resolved.provider, 'google-drive')
      const url = new URL(resolved.url)
      assert.equal(url.host, 'drive.usercontent.google.com')
      assert.equal(url.searchParams.get('id'), id)
      assert.equal(url.searchParams.get('confirm'), 't')
    }
  })

  it('keeps a Drive resource key', () => {
    const resolved = fetchUrl(
      'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?resourcekey=0-abc'
    )
    assert.equal(new URL(resolved.url).searchParams.get('resourcekey'), '0-abc')
  })

  it('refuses Drive folders and links without a file', () => {
    for (const link of [
      'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp',
      'https://drive.google.com/drive/my-drive'
    ]) {
      assert.equal(resolveSharedLink(link).kind, 'refused')
    }
  })

  it('makes Dropbox links download, keeping their key', () => {
    const resolved = fetchUrl(
      'https://www.dropbox.com/scl/fi/abc123/clip.mp4?rlkey=xyz&dl=0'
    )
    const url = new URL(resolved.url)
    assert.equal(resolved.provider, 'dropbox')
    assert.equal(url.searchParams.get('dl'), '1')
    assert.equal(url.searchParams.get('rlkey'), 'xyz')
    assert.equal(url.pathname, '/scl/fi/abc123/clip.mp4')
    assert.equal(
      resolveSharedLink('https://www.dropbox.com/scl/fo/abc/folder?rlkey=x')
        .kind,
      'refused'
    )
  })

  it('sends OneDrive links through the sharing API', () => {
    const resolved = fetchUrl('https://1drv.ms/v/s!AbCdEf123')
    assert.equal(resolved.provider, 'onedrive')
    assert.match(
      resolved.url,
      /^https:\/\/api\.onedrive\.com\/v1\.0\/shares\/u![\w-]+\/root\/content$/
    )
    const sharepoint = fetchUrl(
      'https://contoso.sharepoint.com/:v:/g/personal/a/EAbc?e=1'
    )
    assert.equal(new URL(sharepoint.url).searchParams.get('download'), '1')
  })

  it('refuses streaming sites with a way forward', () => {
    for (const link of [
      'https://www.youtube.com/watch?v=abc',
      'https://youtu.be/abc',
      'https://www.instagram.com/reel/abc/',
      'https://vimeo.com/123'
    ]) {
      const resolved = resolveSharedLink(link)
      assert.equal(resolved.kind, 'refused')
      if (resolved.kind === 'refused')
        assert.match(resolved.message, /Download the video/)
    }
  })

  it('passes other links on unchanged', () => {
    const resolved = fetchUrl('https://cdn.example.com/a/clip.mp4?x=1')
    assert.equal(resolved.provider, null)
    assert.equal(resolved.url, 'https://cdn.example.com/a/clip.mp4?x=1')
    // Not a lookalike of a streaming site.
    assert.equal(resolveSharedLink('https://notyoutube.com/a.mp4').kind, 'fetch')
  })
})

describe('linked file type', () => {
  it('reads the file name from Content-Disposition', () => {
    assert.equal(
      fileNameFromDisposition('attachment; filename="My clip.mp4"'),
      'My clip.mp4'
    )
    assert.equal(
      fileNameFromDisposition(
        "attachment; filename=\"x.mp4\"; filename*=UTF-8''Caf%C3%A9.mov"
      ),
      'Café.mov'
    )
    assert.equal(fileNameFromDisposition('attachment; filename=a.png'), 'a.png')
    assert.equal(fileNameFromDisposition(null), null)
  })

  it('takes the type from the name only for a generic declared type', () => {
    assert.equal(
      mediaTypeFromName('application/octet-stream', 'clip.MOV')?.mediaType,
      'video/quicktime'
    )
    assert.equal(
      mediaTypeFromName('application/octet-stream', 'photo.jpeg')?.mediaType,
      'image/jpeg'
    )
    assert.equal(mediaTypeFromName('', 'clip.m4v')?.mediaType, 'video/mp4')
    assert.equal(mediaTypeFromName('text/html', 'clip.mp4'), null)
    assert.equal(mediaTypeFromName('application/octet-stream', 'doc.pdf'), null)
    assert.equal(mediaTypeFromName('application/octet-stream', null), null)
  })
})
