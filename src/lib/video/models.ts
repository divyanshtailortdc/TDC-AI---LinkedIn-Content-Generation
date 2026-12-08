/**
 * How short videos are made: recorded on the server with the product-video
 * skill's method (src/lib/video/render), the only way the app makes them.
 * Stored on each video's row as its provider and model, so a row from
 * before (an AI clip) can be told apart.
 *
 * Pure data, safe for tests and the browser.
 */

export const RECORDER_PROVIDER = 'recorder'
export const RECORDER_MODEL_ID = 'product-video/recorder'

/**
 * A video the user uploaded for a post (Create from media): not made by the
 * app, so never disclosed as AI-made and never recorded again.
 */
export const UPLOADED_VIDEO_PROVIDER = 'upload'
export const UPLOADED_VIDEO_MODEL_ID = 'user-upload'

/**
 * A short video edited from the user's own clips and photos (Create from
 * media → Short video, src/lib/video/edit): rendered with ffmpeg from the
 * edit plan in the row's prompt. Their own footage, so never disclosed as
 * AI-made.
 */
export const EDITOR_PROVIDER = 'editor'
export const EDITOR_MODEL_ID = 'ffmpeg/editor'
