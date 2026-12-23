// SVG renders larger than the screen (Phase 7b): a hidden window is never
// bigger than the screen's work area, so a picture is captured in tiles of at
// most that size and put back together here. Pure: no Electron.

export interface Tile {
  x: number
  y: number
  width: number
  height: number
}

/** The tiles that cover a width × height picture, in rows. */
export function tilesFor(width: number, height: number, maxW: number, maxH: number): Tile[] {
  const tw = Math.max(1, Math.min(width, maxW))
  const th = Math.max(1, Math.min(height, maxH))
  const out: Tile[] = []
  for (let y = 0; y < height; y += th)
    for (let x = 0; x < width; x += tw)
      out.push({ x, y, width: Math.min(tw, width - x), height: Math.min(th, height - y) })
  return out
}

/**
 * The tiles' pixels (4 bytes each, rows top to bottom, as captured) copied
 * into one width × height picture. A tile captured larger than asked (the
 * window's own size) is cut to its part.
 */
export function stitch(
  width: number,
  height: number,
  tiles: { tile: Tile; pixels: Uint8Array; stride: number }[]
): Uint8Array {
  const out = new Uint8Array(width * height * 4)
  for (const { tile, pixels, stride } of tiles) {
    const row = tile.width * 4
    for (let r = 0; r < tile.height; r++) {
      const from = r * stride
      if (from + row > pixels.length) break
      out.set(pixels.subarray(from, from + row), ((tile.y + r) * width + tile.x) * 4)
    }
  }
  return out
}

/** The frames one render may write to disk, at most (a backstop to the recipe's pixel budget). */
export const MAX_SVG_FRAME_BYTES = 2 * 1024 * 1024 * 1024

/** The pixel budget of one SVG render (a still at most this many pixels). */
export const MAX_SVG_PIXELS = 40_000_000

/** The times (ms) of an animation's frames: from 0, every 1000/fps ms, before its end. */
export function frameTimes(durationMs: number, fps: number): number[] {
  if (durationMs <= 0) return [0]
  const n = Math.max(1, Math.ceil((durationMs * fps) / 1000 - 1e-9))
  return Array.from({ length: n }, (_, i) => Math.round((i * 1000) / fps))
}

/** What a test draw of an SVG came to (1.14.0). */
export type TestDraw =
  /** Drawn in time: its picture (a PNG). */
  | { state: 'ok'; png: Uint8Array }
  /** Not drawn in time, or its process failed. */
  | { state: 'heavy' }
  /** Not an SVG a browser reads (it shows nothing). */
  | { state: 'unreadable' }

/** Renders an SVG's frames to PNG files (the hidden window; a fake in tests). */
export interface SvgFrameRenderer {
  /**
   * The sanitized SVG drawn at width × height at each time (ms), each frame
   * written as a new PNG in `dir` (svg_0001.png…); returns their paths.
   * `background`: a colour behind it (formats without transparency), else none.
   */
  frames(
    svg: string,
    width: number,
    height: number,
    timesMs: number[],
    dir: string,
    signal: AbortSignal,
    background?: string
  ): Promise<string[]>
  /** A PNG as a JPEG (quality 0–100), without ffmpeg. */
  jpeg(png: Uint8Array, quality: number): Uint8Array
  close(): void
}

/** A caption to draw as a transparent PNG (caption-layout.ts fits it to the frame). */
export interface CaptionJob {
  text: string
  /** A Windows font's family name, and its weight (400 or 700). */
  family: string
  weight: number
  /** #rrggbb */
  color: string
  align: 'left' | 'center' | 'right'
  box: boolean
  /** The size asked for (px): made smaller if it doesn't fit. */
  sizePx: number
  frameWidth: number
  frameHeight: number
  /** Kept clear on every side (px). */
  margin: number
}

/** Draws captions (the hidden window; a fake in tests). */
export interface CaptionRenderer {
  caption(job: CaptionJob, signal: AbortSignal): Promise<Uint8Array>
}

/** A rendered frame's file name (1-based). */
export const svgFrameName = (i: number): string => `svg_${String(i).padStart(4, '0')}.png`
/** The same as ffmpeg's image2 pattern. */
export const SVG_FRAME_PATTERN = 'svg_%04d.png'
