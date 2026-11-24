// A caption's layout (Phase 7b, real-data check of PR #20): wrapped to the
// frame's width and made smaller until it fits inside the frame with a
// margin. ffmpeg's drawtext did neither (a long caption ran off both edges)
// and drew emoji as empty boxes, so the app draws the caption itself, as a
// transparent PNG, in its locked-down drawing window (Windows' own fonts,
// emoji included), and ffmpeg only lays that picture over the frames. Pure:
// the window gives the text measurer.

/** Measures a line's width in px at a font size. */
export type Measure = (text: string, px: number) => number

export interface CaptionFit {
  /** The picture the caption goes on. */
  frameWidth: number
  frameHeight: number
  /** The text size asked for (px). */
  sizePx: number
  /** Kept clear on every side of the frame (px). */
  margin: number
  /** A dark band behind the text. */
  box: boolean
}

export interface CaptionLayout {
  lines: string[]
  /** The text size used (≤ the one asked for). */
  px: number
  /** Space around the text inside the picture: the band's padding, or room for the outline. */
  pad: number
  lineHeight: number
  /** The caption picture's size (px). */
  width: number
  height: number
}

/** Never smaller than this (px). */
export const MIN_CAPTION_PX = 8
/** A caption covers at most this share of the frame's height (inside the margins). */
export const CAPTION_MAX_HEIGHT = 0.5

const graphemes = (s: string): string[] => {
  const Seg = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter
  return Seg
    ? Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment)
    : Array.from(s)
}

/** Lines no wider than `max` (words kept whole when they fit; a longer one is broken). */
export function wrapCaption(text: string, max: number, px: number, measure: Measure): string[] {
  const out: string[] = []
  for (const para of text.split('\n')) {
    const words = para.split(/ +/).filter((w) => w.length)
    if (!words.length) {
      out.push('')
      continue
    }
    let line = ''
    for (const word of words) {
      const next = line ? `${line} ${word}` : word
      if (measure(next, px) <= max) {
        line = next
        continue
      }
      if (line) out.push(line)
      line = ''
      if (measure(word, px) <= max) {
        line = word
        continue
      }
      // A word wider than the frame: broken between characters (an emoji stays whole).
      for (const ch of graphemes(word)) {
        if (line && measure(line + ch, px) > max) {
          out.push(line)
          line = ''
        }
        line += ch
      }
    }
    out.push(line)
  }
  return out
}

/**
 * Wrapped to fit the frame's width less its margins, then made smaller (10 %
 * at a time, to MIN_CAPTION_PX) until it also fits CAPTION_MAX_HEIGHT of it.
 */
export function layoutCaption(text: string, measure: Measure, o: CaptionFit): CaptionLayout {
  const maxW = Math.max(1, o.frameWidth - 2 * o.margin)
  const maxH = Math.max(1, (o.frameHeight - 2 * o.margin) * CAPTION_MAX_HEIGHT)
  let px = Math.max(MIN_CAPTION_PX, Math.round(o.sizePx))
  for (;;) {
    const pad = o.box ? Math.round(px * 0.35) : Math.max(1, Math.round(px / 16))
    const lineHeight = Math.round(px * 1.25)
    const lines = wrapCaption(text, Math.max(1, maxW - 2 * pad), px, measure)
    const width = Math.ceil(Math.max(1, ...lines.map((l) => measure(l, px))) + 2 * pad)
    const height = lines.length * lineHeight + 2 * pad
    const fits = width <= maxW && height <= maxH
    if (fits || px <= MIN_CAPTION_PX)
      return { lines, px, pad, lineHeight, width: Math.min(width, maxW), height }
    px = Math.max(MIN_CAPTION_PX, Math.floor(px * 0.9))
  }
}
