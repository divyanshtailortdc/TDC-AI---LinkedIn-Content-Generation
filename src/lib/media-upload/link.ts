import { load } from 'cheerio'
import { platformOfLink } from '@/lib/profile-links'
import { PLATFORMS } from '@/lib/platforms'

/**
 * Media shared as a link (Create from media), read from the link and from
 * what the site answers. Pure, so tests can pin the rules; the fetching is
 * in ./service.
 */

/** A social platform's own pages, which are never fetched for their media. */
export function platformPageName(link: string): string | null {
  let host: string
  try {
    host = new URL(link.trim()).hostname.toLowerCase()
  } catch {
    return null
  }
  if (/(^|\.)tiktok\.com$/.test(host)) return 'TikTok'
  const platform = platformOfLink(`https://${host}/`)
  return platform ? PLATFORMS[platform].name : null
}

/** Why a platform's post link cannot be used, and what to do instead. */
export function platformPageProblem(name: string): string {
  return `${name} does not let other sites download a post’s media. Save the image or video from ${name} to your device and upload it here.`
}

/** What a refusal from the site means for the user, by HTTP status. */
export function linkStatusProblem(status: number): string {
  if (status === 401 || status === 403) {
    return `That site refused to share the file (${status}). Some sites only allow downloads in a browser, and links copied from social apps expire. Save the file to your device and upload it here.`
  }
  if (status === 404 || status === 410) {
    return `Nothing was found at that link (${status}). Check that it is complete, or upload the file.`
  }
  if (status === 429) {
    return 'That site is limiting requests right now (429). Try again in a minute, or upload the file.'
  }
  if (status >= 500) {
    return `That site had a problem answering (${status}). Try again later, or upload the file.`
  }
  return `That link answered ${status}. Check it, or upload the file.`
}

const VIDEO_FILE = /\.(mp4|mov|m4v)(?:$|[?#])/i

/**
 * The media a web page offers when shared (Open Graph / Twitter cards), best
 * first: a video file the page names, then its images. Relative addresses
 * are made absolute; anything not http(s) is left out. At most `max`.
 */
export function pageMediaLinks(html: string, pageUrl: string, max = 3): string[] {
  const $ = load(html)
  const meta = (selector: string) =>
    $(selector)
      .map((_, el) => $(el).attr('content') ?? $(el).attr('href') ?? '')
      .get()
  const videoType = $('meta[property="og:video:type"]').first().attr('content') ?? ''
  const videos = [
    ...meta('meta[property="og:video:secure_url"]'),
    ...meta('meta[property="og:video:url"]'),
    ...meta('meta[property="og:video"]'),
    ...meta('meta[name="twitter:player:stream"]')
  ].filter(v => VIDEO_FILE.test(v) || /^video\/(mp4|quicktime)/i.test(videoType))
  const images = [
    ...meta('meta[property="og:image:secure_url"]'),
    ...meta('meta[property="og:image:url"]'),
    ...meta('meta[property="og:image"]'),
    ...meta('meta[name="twitter:image"]'),
    ...meta('meta[name="twitter:image:src"]'),
    ...meta('link[rel="image_src"]')
  ]
  const out: string[] = []
  for (const value of [...videos, ...images]) {
    const absolute = absoluteHttp(value, pageUrl)
    if (absolute && !out.includes(absolute)) out.push(absolute)
    if (out.length >= max) break
  }
  return out
}

function absoluteHttp(value: string, base: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed, base)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}
