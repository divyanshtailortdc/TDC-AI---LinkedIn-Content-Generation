/**
 * The music library for short videos: a few loops made by
 * scripts/make-music-library.ts, synthesised from scratch (no samples, no
 * third-party audio), so they are free to publish anywhere. Each is a whole
 * number of bars that loops without a seam; the renderer loops it to the
 * video's length and fades it out at the end.
 *
 * The files are in public/music (the editor's preview plays them from there)
 * and deployed with the routes that render (next.config.ts). To add a
 * licensed track, put an .m4a there and list it here.
 *
 * Pure data, safe for the browser.
 */

export const MUSIC_MOODS = [
  'upbeat',
  'calm',
  'corporate',
  'emotional',
  'energetic',
  'playful'
] as const
export type MusicMood = (typeof MUSIC_MOODS)[number]

export interface MusicTrack {
  id: string
  label: string
  mood: MusicMood
  bpm: number
}

export const MUSIC_TRACKS: readonly MusicTrack[] = [
  { id: 'upbeat-pop', label: 'Bright pop', mood: 'upbeat', bpm: 120 },
  { id: 'calm-ambient', label: 'Calm ambient', mood: 'calm', bpm: 80 },
  {
    id: 'corporate-light',
    label: 'Light corporate',
    mood: 'corporate',
    bpm: 100
  },
  { id: 'emotional-keys', label: 'Emotional keys', mood: 'emotional', bpm: 70 },
  {
    id: 'energetic-drive',
    label: 'Energetic drive',
    mood: 'energetic',
    bpm: 128
  },
  { id: 'playful-bounce', label: 'Playful bounce', mood: 'playful', bpm: 110 }
]

export const musicTrackOf = (id: string | null | undefined) =>
  MUSIC_TRACKS.find(t => t.id === id) ?? null

export const trackForMood = (mood: MusicMood | null | undefined) =>
  MUSIC_TRACKS.find(t => t.mood === mood) ?? null

/** Where the browser plays a track: served from public/. */
export const musicTrackUrl = (id: string) => `/music/${id}.m4a`

/** Where the server reads it, relative to the project. */
export const musicTrackPath = (id: string) => `public/music/${id}.m4a`
