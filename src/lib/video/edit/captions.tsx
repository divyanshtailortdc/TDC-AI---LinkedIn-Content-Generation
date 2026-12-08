import { ImageResponse } from 'next/og'
import type { SatoriFont } from '~/lib/media/canvas/fonts'
import {
  ASPECT_SIZE,
  CAPTION_LAYOUT,
  CAPTION_TYPE,
  splitEmphasis,
  type CaptionBox,
  type CaptionColors,
  type CaptionStyle,
  type EditAspect
} from './plan'

/**
 * The words on screen of one moment, drawn as a transparent picture the
 * size of the frame, which ffmpeg lays over the clip (./render.ts). Drawn
 * with satori (next/og) in the brand's typeface rather than with ffmpeg's
 * drawtext: the bundled ffmpeg's text support can't be relied on, and this
 * way wrapping, the brand's fonts and its colours come for free, as they do
 * for the app's other images.
 */

export interface CaptionTheme extends CaptionColors {
  fonts: SatoriFont[]
  /** The family to set words in (loaded in `fonts`). */
  family: string
  weight: 600 | 700 | 800
}

const JUSTIFY: Record<CaptionBox['align'], string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end'
}

/**
 * One caption as a PNG the size of the frame, transparent around the words,
 * which sit in `box` (captionBox in ./plan.ts).
 */
export async function renderCaption(
  text: string,
  aspect: EditAspect,
  style: CaptionStyle,
  theme: CaptionTheme,
  box: CaptionBox
): Promise<Buffer> {
  const { width, height } = ASPECT_SIZE[aspect]
  const layout = CAPTION_LAYOUT[aspect]
  const fontSize = Math.round(
    width *
      layout.fontSize *
      (style === 'bold' ? CAPTION_TYPE.bold : 1) *
      box.scale
  )
  const maxWidth = Math.round(width * layout.maxWidth)
  const [lead, emphasis] = style === 'bold' ? splitEmphasis(text) : [text, '']

  const words =
    style === 'pill' ? (
      <div
        style={{
          display: 'flex',
          maxWidth,
          padding: `${Math.round(fontSize * CAPTION_TYPE.pillPadY)}px ${Math.round(fontSize * CAPTION_TYPE.pillPadX)}px`,
          borderRadius: Math.round(fontSize * CAPTION_TYPE.pillRadius),
          backgroundColor: theme.box,
          color: theme.ink,
          fontSize,
          fontWeight: theme.weight,
          lineHeight: CAPTION_TYPE.pillLineHeight,
          textAlign: 'center',
          justifyContent: 'center'
        }}
      >
        {text}
      </div>
    ) : (
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'center',
          maxWidth,
          color: '#ffffff',
          fontSize,
          fontWeight: 800,
          lineHeight: CAPTION_TYPE.boldLineHeight,
          textAlign: 'center',
          letterSpacing: -0.5,
          textShadow: `0 ${Math.round(fontSize * 0.06)}px ${Math.round(fontSize * 0.35)}px rgba(0,0,0,0.75)`
        }}
      >
        {lead}
        {emphasis ? (
          <span
            style={{
              color: theme.accent,
              marginLeft: Math.round(fontSize * 0.25)
            }}
          >
            {emphasis}
          </span>
        ) : null}
      </div>
    )

  const response = new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: JUSTIFY[box.align],
        paddingTop: Math.round(height * box.top),
        paddingBottom: Math.round(height * (1 - box.bottom)),
        fontFamily: theme.family
      }}
    >
      {words}
    </div>,
    { width, height, fonts: theme.fonts }
  )
  return Buffer.from(await response.arrayBuffer())
}
