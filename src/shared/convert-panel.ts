// The Convert / Edit panel's choices (Phase 7b) as data, and the recipe they
// make: what to make from the images picked (the panel's modes), which
// formats each mode offers, and the panel's settings ↔ a recipe (to save and
// apply presets). Pure, so the window and the tests share it; the main
// process checks every recipe again (checkRecipe) before anything runs.

import type { Asset } from './entities'
import {
  audioNeedOf,
  OUTPUTS,
  recipeOf,
  type AnimationSettings,
  type Aspect,
  type Dither,
  type FontId,
  type Layout,
  type Look,
  type OutputFormat,
  type Position,
  type Recipe,
  type RecipeStep,
  type StillPick
} from './recipe'

/**
 * What the panel makes: convert (an animation to another, or a still edited),
 * extract (stills from an animation), frames (stills → an animation, a
 * slideshow), join (clips end to end), stack (side by side or a grid), svg
 * (an SVG drawn at any size, or its animation recorded).
 */
export type PanelMode = 'convert' | 'extract' | 'frames' | 'join' | 'stack' | 'svg'

export const MODE_LABEL: Record<PanelMode, string> = {
  convert: 'Convert',
  extract: 'Extract stills',
  frames: 'Animation',
  join: 'Join',
  stack: 'Side by side',
  svg: 'Draw SVG'
}

export const ANIMATED_FORMATS: OutputFormat[] = [
  'gif',
  'webp',
  'apng',
  'mp4',
  'webm-vp9',
  'webm-av1'
]
export const STILL_FORMATS: OutputFormat[] = ['png', 'jpeg', 'webp-still', 'avif']

const moves = (a: Pick<Asset, 'animated' | 'media'>): boolean => a.media === 'video' || !!a.animated
const isSvgMime = (m: string | undefined): boolean => !!m && /^image\/svg\+xml\b/i.test(m)

/** The modes these images can be used in (the first is the default). */
export function modesFor(assets: Pick<Asset, 'animated' | 'media' | 'mime'>[]): PanelMode[] {
  if (assets.length === 1) {
    const a = assets[0]
    if (isSvgMime(a.mime)) return ['svg']
    return moves(a) ? ['convert', 'extract'] : ['convert']
  }
  if (assets.every(moves)) return ['join', 'stack']
  if (assets.every((a) => !moves(a))) return ['frames', 'stack']
  // Mixed: frames (the panel says why it can't).
  return ['frames']
}

/** Does this mode (with these images, and an SVG's length) make a still? */
export function makesStill(mode: PanelMode, anyMoving: boolean, svgDurationMs = 0): boolean {
  if (mode === 'extract') return true
  if (mode === 'svg') return svgDurationMs === 0
  if (mode === 'stack' || mode === 'convert') return !anyMoving
  return false
}

/** The settings beyond 7a's (format, frames per second, width, loop, WebP quality). */
export interface PanelExtras {
  crop: Aspect | null
  rotate: 0 | 90 | 180 | 270
  flipH: boolean
  flipV: boolean
  letterbox: Aspect | null
  letterboxColor: string
  speed: number
  direction: 'forward' | 'reverse' | 'boomerang'
  smoothFps: number
  smoothMode: 'blend' | 'motion'
  fadeInMs: number
  fadeOutMs: number
  look: Look
  caption: {
    text: string
    font: FontId
    sizePct: number
    color: string
    position: Position
    box: boolean
  }
  watermark: { assetId: string; position: Position; widthPct: number; opacity: number } | null
  /** Colour to transparent (Phase 14c): the colour, tolerance % and edge softness %. */
  colorkey: { color: string; similarity: number; blend: number } | null
  /** JPEG, AVIF, videos: null keeps the format's own default. */
  quality: number | null
  colors: number
  dither: Dither
  compression: number | null
  maxMb: number | null
  pick: StillPick
  crossfadeMs: number
  layout: Layout
  svg: { width: number; durationMs: number; fps: number }
  /** Sound (Phase 9b; MP4 and WebM only): no sound at all. */
  mute: boolean
  /** The clip's own sound louder or quieter (dB; 0: as it is). */
  volumeDb: number
  /** An audio file you added as the sound, in place of the clip's own. */
  track: {
    assetId: string
    startMs: number
    fadeInMs: number
    fadeOutMs: number
    db: number
  } | null
}

export const NO_LOOK: Look = {
  brightness: 0,
  contrast: 1,
  saturation: 1,
  grayscale: false,
  sharpen: 0,
  blur: 0
}

export const NO_EXTRAS: PanelExtras = {
  crop: null,
  rotate: 0,
  flipH: false,
  flipV: false,
  letterbox: null,
  letterboxColor: '#000000',
  speed: 1,
  direction: 'forward',
  smoothFps: 0,
  smoothMode: 'blend',
  fadeInMs: 0,
  fadeOutMs: 0,
  look: NO_LOOK,
  caption: {
    text: '',
    font: 'segoe',
    sizePct: 8,
    color: '#ffffff',
    position: 'bottom',
    box: false
  },
  watermark: null,
  colorkey: null,
  quality: null,
  colors: 256,
  dither: 'bayer',
  compression: null,
  maxMb: null,
  pick: { mode: 'at', atMs: 0 },
  crossfadeMs: 0,
  layout: 'row',
  svg: { width: 1024, durationMs: 0, fps: 24 },
  mute: false,
  volumeDb: 0,
  track: null
}

const sameLook = (a: Look, b: Look): boolean =>
  (Object.keys(a) as (keyof Look)[]).every((k) => a[k] === b[k])

/**
 * The recipe for the panel's settings. Nothing is added for a setting left
 * as it was, so a plain conversion is exactly 7a's recipe.
 */
export function panelRecipe(
  mode: PanelMode,
  ids: string[],
  opts: AnimationSettings,
  trim: { startMs: number; endMs: number } | null,
  x: PanelExtras
): Recipe {
  const base = recipeOf(mode === 'frames' ? ids : [ids[0]], opts, mode === 'svg' ? null : trim)
  const r: Recipe = { ...base, inputs: [...ids] }
  if (mode !== 'frames') delete r.frameMs
  if (mode === 'join' || mode === 'stack' || mode === 'svg') r.kind = mode
  if (mode === 'stack') r.layout = x.layout
  if (mode === 'frames' && x.crossfadeMs > 0) r.crossfadeMs = x.crossfadeMs
  if (mode === 'svg') {
    r.svg = { ...x.svg }
    // An SVG is drawn at its own width (no resize after).
    r.steps = r.steps.filter((s) => s.op !== 'scale')
  }
  const spec = OUTPUTS[r.output.format]
  // A still has no timing (the panel keeps those settings for when it moves).
  const timing = !spec.still
  const steps: RecipeStep[] = [...r.steps]
  if (x.crop) steps.push({ op: 'crop', aspect: x.crop })
  if (x.rotate) steps.push({ op: 'rotate', deg: x.rotate })
  if (x.flipH || x.flipV) steps.push({ op: 'flip', h: x.flipH, v: x.flipV })
  if (x.letterbox) steps.push({ op: 'letterbox', aspect: x.letterbox, color: x.letterboxColor })
  if (timing && x.speed !== 1) steps.push({ op: 'speed', factor: x.speed })
  if (timing && x.direction !== 'forward') steps.push({ op: x.direction })
  if (timing && x.smoothFps) {
    // Smoothing sets the rate: it replaces a frame rate.
    const i = steps.findIndex((s) => s.op === 'fps')
    if (i >= 0) steps.splice(i, 1)
    steps.push({ op: 'interpolate', fps: x.smoothFps, mode: x.smoothMode })
  }
  if (timing && (x.fadeInMs || x.fadeOutMs))
    steps.push({ op: 'fade', inMs: x.fadeInMs, outMs: x.fadeOutMs })
  if (!sameLook(x.look, NO_LOOK)) steps.push({ op: 'look', ...x.look })
  if (x.colorkey) steps.push({ op: 'colorkey', ...x.colorkey })
  if (x.caption.text.trim()) steps.push({ op: 'caption', ...x.caption })
  if (x.watermark) steps.push({ op: 'watermark', ...x.watermark })
  // Sound: only for MP4 and WebM (kept for when one is picked).
  if (audioNeedOf(r.output.format)) {
    if (x.track) steps.push({ op: 'audio', ...x.track })
    else if (x.mute) steps.push({ op: 'mute' })
    else if (x.volumeDb) steps.push({ op: 'volume', db: x.volumeDb })
  }
  r.steps = timing ? steps : steps.filter((st) => st.op !== 'fps')
  const o = { ...r.output }
  if (spec.still) {
    o.plays = 1
    if (mode === 'extract') o.pick = x.pick
  }
  if (x.quality !== null && (spec.lossy || spec.quality)) o.quality = x.quality
  if (o.format === 'gif') {
    if (x.colors !== 256) o.colors = x.colors
    if (x.dither !== 'bayer') o.dither = x.dither
  }
  if (spec.compression && x.compression !== null) o.compression = x.compression
  if (x.maxMb) o.maxMb = x.maxMb
  r.output = o
  return r
}

/** A recipe for a preset: no images, no trim. */
export function presetRecipe(r: Recipe): Omit<Recipe, 'inputs'> {
  const { inputs: _inputs, ...rest } = r
  return { ...rest, steps: rest.steps.filter((s) => s.op !== 'trim') }
}

/** A preset's recipe back as the panel's settings (over what's there now). */
export function applyRecipe(
  r: Omit<Recipe, 'inputs'>,
  opts: AnimationSettings,
  x: PanelExtras
): { opts: AnimationSettings; x: PanelExtras } {
  const spec = OUTPUTS[r.output.format]
  const step = <K extends RecipeStep['op']>(op: K) =>
    r.steps.find((s) => s.op === op) as Extract<RecipeStep, { op: K }> | undefined
  const o: AnimationSettings = {
    ...opts,
    format: r.output.format,
    fps: step('fps')?.fps ?? 0,
    width: step('scale')?.width ?? 0,
    ...(r.frameMs ? { frameMs: r.frameMs } : {}),
    ...(spec.loops ? { plays: r.output.plays } : spec.still ? {} : { repeat: r.output.plays }),
    ...(spec.quality
      ? { webpQuality: r.output.quality ?? opts.webpQuality, webpLossless: !!r.output.lossless }
      : {})
  }
  const flip = step('flip')
  const smooth = step('interpolate')
  const fade = step('fade')
  const look = step('look')
  const caption = step('caption')
  const mark = step('watermark')
  const letter = step('letterbox')
  const track = step('audio')
  const key = step('colorkey')
  const next: PanelExtras = {
    ...NO_EXTRAS,
    crop: step('crop')?.aspect ?? null,
    rotate: step('rotate')?.deg ?? 0,
    flipH: !!flip?.h,
    flipV: !!flip?.v,
    letterbox: letter?.aspect ?? null,
    letterboxColor: letter?.color ?? NO_EXTRAS.letterboxColor,
    speed: step('speed')?.factor ?? 1,
    direction: step('boomerang') ? 'boomerang' : step('reverse') ? 'reverse' : 'forward',
    smoothFps: smooth?.fps ?? 0,
    smoothMode: smooth?.mode ?? 'blend',
    fadeInMs: fade?.inMs ?? 0,
    fadeOutMs: fade?.outMs ?? 0,
    look: look
      ? {
          brightness: look.brightness,
          contrast: look.contrast,
          saturation: look.saturation,
          grayscale: look.grayscale,
          sharpen: look.sharpen,
          blur: look.blur
        }
      : NO_LOOK,
    caption: caption
      ? {
          text: caption.text,
          font: caption.font,
          sizePct: caption.sizePct,
          color: caption.color,
          position: caption.position,
          box: caption.box
        }
      : NO_EXTRAS.caption,
    watermark: mark
      ? {
          assetId: mark.assetId,
          position: mark.position,
          widthPct: mark.widthPct,
          opacity: mark.opacity
        }
      : null,
    colorkey: key ? { color: key.color, similarity: key.similarity, blend: key.blend } : null,
    quality: spec.quality ? null : (r.output.quality ?? null),
    colors: r.output.colors ?? 256,
    dither: r.output.dither ?? 'bayer',
    compression: r.output.compression ?? null,
    maxMb: r.output.maxMb ?? null,
    pick: r.output.pick ?? x.pick,
    crossfadeMs: r.crossfadeMs ?? 0,
    layout: r.layout ?? x.layout,
    svg: r.svg ? { ...r.svg } : x.svg,
    mute: !!step('mute'),
    volumeDb: step('volume')?.db ?? 0,
    track: track
      ? {
          assetId: track.assetId,
          startMs: track.startMs,
          fadeInMs: track.fadeInMs,
          fadeOutMs: track.fadeOutMs,
          db: track.db
        }
      : null
  }
  return { opts: o, x: next }
}
