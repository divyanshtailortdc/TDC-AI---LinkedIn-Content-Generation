import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { randomUUID } from 'crypto'
import { env } from '~/env'
import { decodeImageDataUrl, toDataUrl, type ImageBytes } from './brand-logo'

/**
 * Where post images live. Generation hands over the image's bytes; with
 * STORAGE_BUCKET set they are uploaded and the `post_media` row keeps only
 * `storage://<key>`, so the database never holds the bytes. Without a bucket
 * they are stored as a data URL. Stock and reviewer-pasted images are already
 * https links and are left alone.
 *
 * Any S3-compatible store works: Google Cloud Storage (with HMAC keys),
 * Cloudflare R2, AWS S3, or LocalStack/MinIO locally. Which one is set by the
 * STORAGE_* variables alone, so the app moves between hosts without code
 * changes. Rows hold no bucket name: copying the objects to another bucket
 * under the same keys and changing the variables is the whole move.
 *
 * The bucket can stay private: the browser gets a signed link, and the server
 * reads the bytes itself when it needs them (editing an image).
 *
 * No `server-only` import, so tests can run the parts that need no bucket.
 */

const PREFIX = 'storage://'

const EXTENSION_BY_TYPE: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp'
}
const TYPE_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp'
}

let s3: S3Client | undefined
const client = () =>
  (s3 ??= new S3Client({
    region: env.STORAGE_REGION,
    endpoint: env.STORAGE_ENDPOINT,
    // Path-style addressing is the one every S3-compatible store accepts.
    forcePathStyle: true,
    credentials:
      env.STORAGE_ACCESS_KEY_ID && env.STORAGE_SECRET_ACCESS_KEY
        ? {
            accessKeyId: env.STORAGE_ACCESS_KEY_ID,
            secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY
          }
        : undefined,
    // The SDK adds CRC checksums to every request by default, which Google
    // Cloud Storage rejects; send them only where an operation requires one.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED'
  }))

const requireBucket = () => {
  if (!env.STORAGE_BUCKET) {
    throw new Error(
      'This image is in object storage, but STORAGE_BUCKET is not set'
    )
  }
  return env.STORAGE_BUCKET
}

/** True when the value is an object in the bucket rather than a link or data. */
export const isStoredImage = (
  value: string | null | undefined
): value is string => Boolean(value?.startsWith(PREFIX))

export const storedImageKey = (value: string) => value.slice(PREFIX.length)

/** Every image of a draft sits under one prefix, so they can be deleted together. */
const draftPrefix = (draftId: string) => `drafts/${draftId}/`

/**
 * What a `post_media` image column should hold for this value: the stored
 * object for image bytes or a data URL, a link as it is. Each upload gets a
 * new key, so an object never changes once written and can be cached for good.
 *
 * Without a bucket, or when the upload fails, the image is kept as a data URL,
 * so it is not lost; the move script (scripts/move-media-images-to-storage.ts)
 * uploads it later.
 */
export async function storeImage(
  value: ImageBytes | string | null | undefined,
  draftId: string
): Promise<string | null> {
  if (!value) return null
  const inline = () =>
    typeof value === 'string' ? value : toDataUrl(value.buffer, value.mediaType)
  if (!env.STORAGE_BUCKET) return inline()
  const image = typeof value === 'string' ? decodeImageDataUrl(value) : value
  if (!image) return inline()

  const extension = EXTENSION_BY_TYPE[image.mediaType] ?? 'png'
  const key = `${draftPrefix(draftId)}${randomUUID()}.${extension}`
  try {
    await client().send(
      new PutObjectCommand({
        Bucket: env.STORAGE_BUCKET,
        Key: key,
        Body: image.buffer,
        ContentType: image.mediaType,
        CacheControl: 'private, max-age=31536000, immutable'
      })
    )
  } catch (err) {
    console.error(`Could not upload an image for draft ${draftId}:`, err)
    return inline()
  }
  return `${PREFIX}${key}`
}

/**
 * Both images of a media row, uploaded together: a generated image's bytes or
 * a stock link, and the image before the logo went on, when there is one.
 */
export async function storeMediaImages(
  draftId: string,
  images: { image?: ImageBytes; imageUrl?: string | null; baseImage?: ImageBytes }
) {
  const [imageUrl, baseImageUrl] = await Promise.all([
    storeImage(images.image ?? images.imageUrl, draftId),
    storeImage(images.baseImage, draftId)
  ])
  return { imageUrl, baseImageUrl }
}

/**
 * An identity's example post (src/lib/visual-examples), stored under its own
 * prefix. Like storeImage, it is kept as a data URL when there is no bucket
 * or the upload fails.
 */
export async function storeExampleImage(
  image: ImageBytes,
  accountId: string
): Promise<string> {
  const inline = () => toDataUrl(image.buffer, image.mediaType)
  if (!env.STORAGE_BUCKET) return inline()
  const extension = EXTENSION_BY_TYPE[image.mediaType] ?? 'jpg'
  const key = `examples/${accountId}/${randomUUID()}.${extension}`
  try {
    await client().send(
      new PutObjectCommand({
        Bucket: env.STORAGE_BUCKET,
        Key: key,
        Body: image.buffer,
        ContentType: image.mediaType,
        CacheControl: 'private, max-age=31536000, immutable'
      })
    )
  } catch (err) {
    console.error(`Could not upload an example image for ${accountId}:`, err)
    return inline()
  }
  return `${PREFIX}${key}`
}

/**
 * A blog's image (its featured image), stored under the blog's own prefix.
 * Like storeImage, it is kept as a data URL when there is no bucket or the
 * upload fails.
 */
export async function storeBlogImage(
  image: ImageBytes,
  blogId: string
): Promise<string> {
  const inline = () => toDataUrl(image.buffer, image.mediaType)
  if (!env.STORAGE_BUCKET) return inline()
  const extension = EXTENSION_BY_TYPE[image.mediaType] ?? 'webp'
  const key = `blogs/${blogId}/${randomUUID()}.${extension}`
  try {
    await client().send(
      new PutObjectCommand({
        Bucket: env.STORAGE_BUCKET,
        Key: key,
        Body: image.buffer,
        ContentType: image.mediaType,
        CacheControl: 'private, max-age=31536000, immutable'
      })
    )
  } catch (err) {
    console.error(`Could not upload an image for blog ${blogId}:`, err)
    return inline()
  }
  return `${PREFIX}${key}`
}

/** A stored image's bytes, or a data URL's; null for a link or an unreadable value. */
export async function loadImageBytes(
  value: string
): Promise<ImageBytes | null> {
  if (!isStoredImage(value)) return decodeImageDataUrl(value)
  return decodeImageDataUrl(await loadImageDataUrl(value))
}

/**
 * Uploads a draft's file that is not an image (a Reel's video) under the
 * draft's prefix, so deleting the draft's images deletes it too. Unlike an
 * image it is never kept inline: it throws when there is no bucket or the
 * upload fails.
 */
export async function storeDraftFile(
  draftId: string,
  file: { buffer: Buffer; mediaType: string; extension: string }
): Promise<string> {
  const bucket = requireBucket()
  const key = `${draftPrefix(draftId)}${randomUUID()}.${file.extension}`
  await client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: file.buffer,
      ContentType: file.mediaType,
      CacheControl: 'private, max-age=31536000, immutable'
    })
  )
  return `${PREFIX}${key}`
}

/**
 * Media a user uploads to make posts from (Create from media) waits under
 * its identity's own prefix until posts are made from it; each post then
 * gets its own copy under its draft prefix (copyStoredFileToDraft), so
 * deleting one post never takes another's media with it.
 */
const uploadPrefix = (accountId: string) => `uploads/${accountId}/`

/**
 * An upload's stored value from the id the browser holds ("<uuid>.<ext>"),
 * always under this identity's prefix: an id cannot name another's file.
 * Null for an id that is not one.
 */
export function uploadValueOf(accountId: string, uploadId: string): string | null {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{2,5}$/.test(uploadId)
    ? `${PREFIX}${uploadPrefix(accountId)}${uploadId}`
    : null
}

/** The id the browser holds for an upload: its file name in the bucket. */
export const uploadIdOf = (value: string) => value.slice(value.lastIndexOf('/') + 1)

/** Whether uploads can be stored at all: they need the bucket. */
export const canStoreUploads = () => Boolean(env.STORAGE_BUCKET)

/**
 * A new upload's place and a signed link the browser PUTs the file to,
 * straight into the bucket: a video is far larger than a request to the app
 * may be (Vercel takes 4.5 MB). The link takes only this content type.
 */
export async function createUploadTarget(
  accountId: string,
  file: { mediaType: string; extension: string }
): Promise<{ value: string; uploadUrl: string }> {
  return signedUploadTarget(
    `${uploadPrefix(accountId)}${randomUUID()}.${file.extension}`,
    file.mediaType
  )
}

/** A signed link that PUTs one file of this type to `key`, for 15 minutes. */
async function signedUploadTarget(
  key: string,
  mediaType: string
): Promise<{ value: string; uploadUrl: string }> {
  const bucket = requireBucket()
  const uploadUrl = await getSignedUrl(
    client(),
    new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: mediaType }),
    { expiresIn: 15 * 60 }
  )
  return { value: `${PREFIX}${key}`, uploadUrl }
}

/**
 * Files attached to one of Robin's chats (src/lib/assistant/chat-files.ts)
 * sit under the chat's own prefix, inside its identity's, so a file id from
 * the browser can only ever name a file of that chat, and deleting the chat
 * deletes them together.
 */
const chatFilePrefix = (accountId: string, chatId: string) =>
  `assistant/${accountId}/${chatId}/`

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const isUuidText = (value: string) => new RegExp(`^${UUID}$`).test(value)
const isFileId = (value: string) =>
  new RegExp(`^${UUID}\\.[a-z0-9]{2,5}$`).test(value)

/** A chat file's stored value from its id ("<uuid>.<ext>"); null for an id that is not one. */
export function chatFileValueOf(
  accountId: string,
  chatId: string,
  fileId: string
): string | null {
  return isUuidText(accountId) && isUuidText(chatId) && isFileId(fileId)
    ? `${PREFIX}${chatFilePrefix(accountId, chatId)}${fileId}`
    : null
}

/**
 * A new chat file's id and the signed link the browser PUTs it to. The link
 * signs the file's type and exact size, so the bucket refuses any other file
 * sent to it (a page passed off as a PDF, or a far larger file).
 */
export async function createChatFileTarget(
  accountId: string,
  chatId: string,
  file: { mediaType: string; extension: string; size: number }
): Promise<{ fileId: string; uploadUrl: string }> {
  if (!isUuidText(accountId) || !isUuidText(chatId))
    throw new Error('A chat file needs an identity and a chat.')
  if (!Number.isSafeInteger(file.size) || file.size <= 0)
    throw new Error('A chat file needs its size.')
  const fileId = `${randomUUID()}.${file.extension}`
  const uploadUrl = await getSignedUrl(
    client(),
    new PutObjectCommand({
      Bucket: requireBucket(),
      Key: `${chatFilePrefix(accountId, chatId)}${fileId}`,
      ContentType: file.mediaType,
      ContentLength: file.size
    }),
    {
      expiresIn: 15 * 60,
      signableHeaders: new Set(['content-type', 'content-length'])
    }
  )
  return { fileId, uploadUrl }
}

/**
 * A link that opens a chat file in the browser, served as `mediaType`
 * whatever the bucket holds, so a file can never open as a web page.
 */
export async function chatFileViewUrl(
  value: string,
  mediaType: string
): Promise<string> {
  return getSignedUrl(
    client(),
    new GetObjectCommand({
      Bucket: requireBucket(),
      Key: storedImageKey(value),
      ResponseContentType: mediaType,
      ResponseContentDisposition: 'inline'
    }),
    { expiresIn: LINK_LIFETIME_SECONDS }
  )
}

/** Stores an upload the server fetched itself (a shared link). */
export async function storeUpload(
  accountId: string,
  file: { buffer: Buffer; mediaType: string; extension: string }
): Promise<string> {
  const bucket = requireBucket()
  const key = `${uploadPrefix(accountId)}${randomUUID()}.${file.extension}`
  await client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: file.buffer,
      ContentType: file.mediaType,
      CacheControl: 'private, max-age=31536000, immutable'
    })
  )
  return `${PREFIX}${key}`
}

/** A stored file's size and type, or null when there is no such file. */
export async function statStoredFile(
  value: string
): Promise<{ byteSize: number; contentType: string | null } | null> {
  if (!isStoredImage(value)) return null
  try {
    const head = await client().send(
      new HeadObjectCommand({ Bucket: requireBucket(), Key: storedImageKey(value) })
    )
    return { byteSize: head.ContentLength ?? 0, contentType: head.ContentType ?? null }
  } catch (err) {
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata
      ?.httpStatusCode
    if (status === 404 || (err as { name?: string }).name === 'NotFound') return null
    throw err
  }
}

/** A stored file's bytes (an uploaded image, to look at or copy). */
export async function loadStoredBytes(value: string): Promise<Buffer> {
  const object = await client().send(
    new GetObjectCommand({ Bucket: requireBucket(), Key: storedImageKey(value) }),
    { abortSignal: AbortSignal.timeout(120_000) }
  )
  if (!object.Body) throw new Error(`Stored file ${value} is empty`)
  return Buffer.from(await object.Body.transformToByteArray())
}

/**
 * A copy of a stored file under a draft's prefix, so it is deleted with the
 * draft. Copied inside the bucket; a store that refuses CopyObject gets the
 * bytes read and written again.
 */
export async function copyStoredFileToDraft(
  value: string,
  draftId: string,
  file: { mediaType: string; extension: string }
): Promise<string> {
  const bucket = requireBucket()
  const key = `${draftPrefix(draftId)}${randomUUID()}.${file.extension}`
  try {
    await client().send(
      new CopyObjectCommand({
        Bucket: bucket,
        Key: key,
        CopySource: `${bucket}/${storedImageKey(value)
          .split('/')
          .map(encodeURIComponent)
          .join('/')}`,
        ContentType: file.mediaType,
        CacheControl: 'private, max-age=31536000, immutable',
        MetadataDirective: 'REPLACE'
      })
    )
  } catch (err) {
    console.warn(`Copying ${value} failed; uploading the bytes again:`, err)
    await client().send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: await loadStoredBytes(value),
        ContentType: file.mediaType,
        CacheControl: 'private, max-age=31536000, immutable'
      })
    )
  }
  return `${PREFIX}${key}`
}

/**
 * A signed link to a stored file, good for `expiresInSeconds` (at most 7
 * days, as S3 signs): for a service that fetches it later, such as Buffer
 * downloading a Reel's video.
 */
export async function signedStoredUrl(
  value: string,
  expiresInSeconds: number
): Promise<string> {
  if (!isStoredImage(value)) return value
  return getSignedUrl(
    client(),
    new GetObjectCommand({ Bucket: requireBucket(), Key: storedImageKey(value) }),
    { expiresIn: Math.min(expiresInSeconds, 7 * 24 * 60 * 60) }
  )
}

/**
 * A stored file as a stream, whole or the byte range asked for ("bytes=0-1023"),
 * for a route that serves it on (a Reel's video to Buffer). Throws when the
 * bucket has no such file.
 */
export async function openStoredFile(
  value: string,
  range?: string | null
): Promise<{
  body: ReadableStream
  contentType: string | null
  contentLength: number | null
  /** Set for a range: "bytes 0-1023/9590574". */
  contentRange: string | null
}> {
  const object = await client().send(
    new GetObjectCommand({
      Bucket: requireBucket(),
      Key: storedImageKey(value),
      ...(range && { Range: range })
    })
  )
  if (!object.Body) throw new Error(`Stored file ${value} is empty`)
  return {
    body: object.Body.transformToWebStream(),
    contentType: object.ContentType ?? null,
    contentLength: object.ContentLength ?? null,
    contentRange: object.ContentRange ?? null
  }
}

/** A signed link that saves the stored file as `fileName` instead of opening it. */
export async function downloadableStoredUrl(value: string, fileName: string): Promise<string> {
  if (!isStoredImage(value)) return value
  return getSignedUrl(
    client(),
    new GetObjectCommand({
      Bucket: requireBucket(),
      Key: storedImageKey(value),
      ResponseContentDisposition: `attachment; filename="${fileName.replace(/[^\w.-]/g, '-')}"`
    }),
    { expiresIn: LINK_LIFETIME_SECONDS }
  )
}

// Links are signed for a fixed window rather than from the moment they are
// asked for, so every request in the same half hour gets the same link and the
// browser serves a reopened post from its cache. A link is good for at least
// an hour after it is handed out.
const SIGNING_WINDOW_MS = 30 * 60 * 1000
const LINK_LIFETIME_SECONDS = 90 * 60
let signedWindow = 0
const signedLinks = new Map<string, string>()

/** A link the browser can load: signed for a stored image, the value itself otherwise. */
export async function viewableImageUrl(value: string): Promise<string> {
  if (!isStoredImage(value)) return value

  const windowStart =
    Math.floor(Date.now() / SIGNING_WINDOW_MS) * SIGNING_WINDOW_MS
  if (windowStart !== signedWindow) {
    signedWindow = windowStart
    signedLinks.clear()
  }
  const cached = signedLinks.get(value)
  if (cached) return cached

  const url = await getSignedUrl(
    client(),
    new GetObjectCommand({
      Bucket: requireBucket(),
      Key: storedImageKey(value)
    }),
    { expiresIn: LINK_LIFETIME_SECONDS, signingDate: new Date(windowStart) }
  )
  signedLinks.set(value, url)
  return url
}

/** The image as a data URL, for code that needs the bytes (an image edit). */
export async function loadImageDataUrl(value: string): Promise<string> {
  if (!isStoredImage(value)) return value
  const key = storedImageKey(value)
  const object = await client().send(
    new GetObjectCommand({ Bucket: requireBucket(), Key: key }),
    // Covers reading the body too: a stalled read must not hold up a publish.
    { abortSignal: AbortSignal.timeout(30_000) }
  )
  if (!object.Body) throw new Error(`Stored image ${key} is empty`)
  const bytes = Buffer.from(await object.Body.transformToByteArray())
  const extension = key.slice(key.lastIndexOf('.') + 1)
  return toDataUrl(bytes, TYPE_BY_EXTENSION[extension] ?? 'image/png')
}

/**
 * Deletes stored images no row points at any more (a carousel slide drawn
 * again). Links and data URLs are left alone; a failure is only logged.
 */
export async function deleteStoredImages(values: Array<string | null | undefined>) {
  const bucket = env.STORAGE_BUCKET
  if (!bucket) return
  await Promise.all(
    values.filter(isStoredImage).map(value =>
      client()
        .send(new DeleteObjectCommand({ Bucket: bucket, Key: storedImageKey(value) }))
        .catch(err => console.error(`Could not delete stored image ${value}:`, err))
    )
  )
}

/**
 * Deletes every stored object under a prefix. One request per object, since
 * Google Cloud Storage has no batch delete in its S3 API. A failure is only
 * logged: a leftover object costs storage, not correctness.
 */
async function deletePrefix(prefix: string, what: string) {
  const bucket = env.STORAGE_BUCKET
  if (!bucket) return
  try {
    let token: string | undefined
    do {
      const page = await client().send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ContinuationToken: token
        })
      )
      await Promise.all(
        (page.Contents ?? []).map(object =>
          client().send(
            new DeleteObjectCommand({ Bucket: bucket, Key: object.Key })
          )
        )
      )
      token = page.IsTruncated ? page.NextContinuationToken : undefined
    } while (token)
  } catch (err) {
    console.error(`Could not delete the images of ${what}:`, err)
  }
}

/** Deletes every stored image of a draft, after its media rows are gone. */
export async function deleteDraftImages(draftId: string) {
  await deletePrefix(draftPrefix(draftId), `draft ${draftId}`)
}

/** Deletes every file attached to one of Robin's chats, after the chat is gone. */
export async function deleteChatFiles(accountId: string, chatId: string) {
  if (!isUuidText(accountId) || !isUuidText(chatId)) return
  await deletePrefix(chatFilePrefix(accountId, chatId), `chat ${chatId}`)
}

/** Deletes every stored image of a blog (its featured images), after it is gone. */
export async function deleteBlogImages(blogId: string) {
  await deletePrefix(`blogs/${blogId}/`, `blog ${blogId}`)
}

const UPLOAD_SIDECAR_SUFFIX = '.analysis-cache.json'

function sidecarKey(uploadValue: string): string | null {
  if (!isStoredImage(uploadValue)) return null
  const key = storedImageKey(uploadValue)
  if (!key.startsWith('uploads/')) return null
  return `${key}${UPLOAD_SIDECAR_SUFFIX}`
}

/** Stores small intermediate JSON metadata alongside an upload; non-fatal on failure. */
export async function storeUploadSidecar(
  uploadValue: string,
  jsonText: string
): Promise<void> {
  const bucket = env.STORAGE_BUCKET
  const key = sidecarKey(uploadValue)
  if (!bucket || !key) return
  try {
    await client().send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: Buffer.from(jsonText, 'utf8'),
        ContentType: 'application/json',
        CacheControl: 'private, max-age=86400'
      })
    )
  } catch (err) {
    console.warn(`Could not store upload sidecar for ${uploadValue}:`, err)
  }
}

/** Reads stored intermediate JSON metadata for an upload; null when missing. */
export async function loadUploadSidecar(
  uploadValue: string
): Promise<string | null> {
  const bucket = env.STORAGE_BUCKET
  const key = sidecarKey(uploadValue)
  if (!bucket || !key) return null
  try {
    const object = await client().send(
      new GetObjectCommand({ Bucket: bucket, Key: key }),
      { abortSignal: AbortSignal.timeout(5_000) }
    )
    if (!object.Body) return null
    return Buffer.from(await object.Body.transformToByteArray()).toString('utf8')
  } catch {
    return null
  }
}

/** Removes the intermediate analysis sidecar once the upload itself is consumed. */
export async function deleteUploadSidecar(uploadValue: string): Promise<void> {
  const bucket = env.STORAGE_BUCKET
  const key = sidecarKey(uploadValue)
  if (!bucket || !key) return
  await client()
    .send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
    .catch(() => {})
}
