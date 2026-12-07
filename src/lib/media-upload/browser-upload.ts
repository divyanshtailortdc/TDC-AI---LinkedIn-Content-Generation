/**
 * Uploading media from the browser, shared by Create from media and the New
 * blog form: the file goes straight to storage on a signed link (a video is
 * far over Vercel's 4.5 MB request limit), and the app's JSON routes answer
 * { success, error }. Browser only.
 */

import { STORAGE_TOO_LARGE } from './rules'

/** PUTs the file to its signed link, reporting progress; rejects with a message. */
export function putFile(
  url: string,
  file: File,
  mediaType: string,
  onProgress: (fraction: number) => void,
  signal: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    xhr.setRequestHeader('Content-Type', mediaType)
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) onProgress(e.loaded / e.total)
    }
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(
            new Error(
              xhr.status === 413
                ? STORAGE_TOO_LARGE
                : `The upload failed (${xhr.status}). Try again.`
            )
          )
    xhr.onerror = () =>
      reject(
        new Error(
          'The upload could not reach storage. Check your connection; if it keeps failing, the storage bucket may not allow uploads from this site (CORS).'
        )
      )
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(file)
  })
}

/** POSTs JSON to one of the app's routes; its answer, or a rejection with its error. */
export async function postJson<T>(
  url: string,
  body: unknown,
  signal?: AbortSignal
): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Something went wrong. Try again.')
  }
  return data as T
}
