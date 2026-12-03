// A conversion "recipe" (Phase 7): what to make from which images, as data.
// It is checked against an allow-list (each operation, each value's range)
// and only then turned into ffmpeg's arguments by the main process
// (media/recipe-args.ts); nobody, you or the AI, ever gives ffmpeg a command
// line. Phase 7b adds the toolkit: more outputs (APNG, stills, AVIF), size
// and shape, timing, look, captions and watermarks, joining and stacking,
// extracting frames, "fit under N MB", and SVG. Every value is a number, a
// boolean, or one word from a fixed list here; a caption's text never reaches
// the filter graph (it goes to ffmpeg in a file of the app's own).
// Phase 9b adds sound: mute, volume, and an audio track from an audio file
// you added (an audio upload of the app's own), for MP4 and WebM only.

export type OutputFormat =
  'gif' | 'webp' | 'apng' | 'mp4' | 'webm-vp9' | 'webm-av1' | 'png' | 'jpeg' | 'webp-still' | 'avif'

/** What an output needs from the ffmpeg build (FfmpegEncoders key). */
export type EncoderNeed =
  'gif' | 'webp' | 'h264' | 'vp9' | 'av1' | 'apng' | 'png' | 'jpeg' | 'webpStill'

/** A video's sound encoder (Phase 9b): MP4 with ffmpeg's own AAC, WebM with Opus. */
export type AudioNeed = 'aac' | 'opus'

/** The sound encoder this output needs, or null when it has no sound (not a video). */
export function audioNeedOf(format: OutputFormat): AudioNeed | null {
  if (format === 'mp4') return 'aac'
  if (format === 'webm-vp9' || format === 'webm-av1') return 'opus'
  return null
}

/** ffmpeg's encoder for it. */
export const AUDIO_ENCODER: Readonly<Record<AudioNeed, string>> = { aac: 'aac', opus: 'libopus' }

export interface OutputSpec {
  label: string
  ext: string
  mime: string
  media: 'image' | 'video'
  needs: EncoderNeed
  /** It can loop by itself (GIF, WebP, APNG); videos repeat instead. */
  loops: boolean
  /** A still image (one picture per file). */
  still?: boolean
  /** Has WebP's quality / lossless settings (always set). */
  quality?: boolean
  /** Quality 0–100: always set (JPEG, AVIF), or only when you pick one (videos). */
  lossy?: 'default' | 'optional'
  /** Compression level 0–6 (WebP, PNG, APNG): smaller files, slower. */
  compression?: boolean
}

export const OUTPUTS: Readonly<Record<OutputFormat, OutputSpec>> = {
  gif: { label: 'GIF', ext: 'gif', mime: 'image/gif', media: 'image', needs: 'gif', loops: true },
  webp: {
    label: 'Animated WebP',
    ext: 'webp',
    mime: 'image/webp',
    media: 'image',
    needs: 'webp',
    loops: true,
    quality: true,
    compression: true
  },
  apng: {
    label: 'APNG',
    ext: 'png',
    mime: 'image/png',
    media: 'image',
    needs: 'apng',
    loops: true,
    compression: true
  },
  mp4: {
    label: 'MP4 (H.264)',
    ext: 'mp4',
    mime: 'video/mp4',
    media: 'video',
    needs: 'h264',
    loops: false,
    lossy: 'optional'
  },
  'webm-vp9': {
    label: 'WebM (VP9)',
    ext: 'webm',
    mime: 'video/webm',
    media: 'video',
    needs: 'vp9',
    loops: false,
    lossy: 'optional'
  },
  'webm-av1': {
    label: 'WebM (AV1)',
    ext: 'webm',
    mime: 'video/webm',
    media: 'video',
    needs: 'av1',
    loops: false,
    lossy: 'optional'
  },
  png: {
    label: 'PNG',
    ext: 'png',
    mime: 'image/png',
    media: 'image',
    needs: 'png',
    loops: false,
    still: true,
    compression: true
  },
  jpeg: {
    label: 'JPEG',
    ext: 'jpg',
    mime: 'image/jpeg',
    media: 'image',
    needs: 'jpeg',
    loops: false,
    still: true,
    lossy: 'default'
  },
  'webp-still': {
    label: 'WebP',
    ext: 'webp',
    mime: 'image/webp',
    media: 'image',
    needs: 'webpStill',
    loops: false,
    still: true,
    quality: true,
    compression: true
  },
  avif: {
    label: 'AVIF',
    ext: 'avif',
    mime: 'image/avif',
    media: 'image',
    needs: 'av1',
    loops: false,
    still: true,
    lossy: 'default'
  }
}

/** Fixed choices (the window and the chat's tool offer exactly these). */
export const ASPECTS = ['1:1', '9:16', '16:9', '4:5'] as const
export type Aspect = (typeof ASPECTS)[number]

export const POSITIONS = [
  'top-left',
  'top',
  'top-right',
  'left',
  'center',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right'
] as const
export type Position = (typeof POSITIONS)[number]

/**
 * Caption fonts: Windows' own, by name (the app draws captions in its
 * drawing window; Windows' emoji font fills in emoji).
 */
export const FONTS = {
  segoe: { label: 'Segoe UI', family: 'Segoe UI', weight: 400 },
  'segoe-bold': { label: 'Segoe UI Bold', family: 'Segoe UI', weight: 700 },
  arial: { label: 'Arial', family: 'Arial', weight: 400 },
  georgia: { label: 'Georgia', family: 'Georgia', weight: 400 },
  consolas: { label: 'Consolas', family: 'Consolas', weight: 400 },
  impact: { label: 'Impact', family: 'Impact', weight: 400 }
} as const
export type FontId = keyof typeof FONTS

export const DITHERS = ['bayer', 'floyd_steinberg', 'sierra2_4a', 'none'] as const
export type Dither = (typeof DITHERS)[number]

export const LAYOUTS = ['row', 'column', 'grid'] as const
export type Layout = (typeof LAYOUTS)[number]

export interface Look {
  /** −1…1 (0: unchanged). */
  brightness: number
  /** 0…2 (1: unchanged). */
  contrast: number
  /** 0…3 (1: unchanged). */
  saturation: number
  grayscale: boolean
  /** 0…2 (0: none). */
  sharpen: number
  /** 0…20 px (0: none). */
  blur: number
}

/** The operations. Each has fixed, checked values. */
export type RecipeStep =
  /** Keep only this part (ms from the start). */
  | { op: 'trim'; startMs: number; endMs: number }
  /** Frames per second of the output. */
  | { op: 'fps'; fps: number }
  /** The output's width (height follows; the aspect ratio is kept). */
  | { op: 'scale'; width: number }
  /** Cut to this shape (the largest centred part). */
  | { op: 'crop'; aspect: Aspect }
  | { op: 'rotate'; deg: 90 | 180 | 270 }
  | { op: 'flip'; h: boolean; v: boolean }
  /** Bars to this shape (nothing is cut). */
  | { op: 'letterbox'; aspect: Aspect; color: string }
  /** 0.25–4× (2: twice as fast). */
  | { op: 'speed'; factor: number }
  | { op: 'reverse' }
  /** Forwards, then backwards. */
  | { op: 'boomerang' }
  /** Make in-between frames, up to this rate (blend: cross-fades; motion: estimated motion, slow). */
  | { op: 'interpolate'; fps: number; mode: 'blend' | 'motion' }
  /** From and to black. */
  | { op: 'fade'; inMs: number; outMs: number }
  /**
   * Colour to transparent (Phase 14c, ffmpeg's colorkey): every pixel within
   * `similarity` % of the colour becomes transparent (everywhere in the
   * picture); `blend` % softens the edge. Only outputs that keep transparency.
   */
  | { op: 'colorkey'; color: string; similarity: number; blend: number }
  | ({ op: 'look' } & Look)
  | {
      op: 'caption'
      text: string
      font: FontId
      /** Text height, % of the picture's height. */
      sizePct: number
      color: string
      position: Position
      /** A dark band behind the text. */
      box: boolean
    }
  /** No sound in the result (Phase 9b). */
  | { op: 'mute' }
  /** The clip's own sound louder or quieter, in dB (−30…+20). */
  | { op: 'volume'; db: number }
  /**
   * An audio file you added (an audio upload) as the sound, in place of the
   * clip's own: from `startMs` into the file, at `db`, faded in and out, and
   * cut or padded with silence to the video's length.
   */
  | {
      op: 'audio'
      assetId: string
      startMs: number
      fadeInMs: number
      fadeOutMs: number
      db: number
    }
  | {
      op: 'watermark'
      /** A still from the gallery. */
      assetId: string
      position: Position
      /** Its width, % of the picture's width. */
      widthPct: number
      /** 0–1. */
      opacity: number
    }

export type StepOp = RecipeStep['op']

/** Outputs that keep transparency (Colour to transparent). */
export const ALPHA_OUTPUTS: readonly OutputFormat[] = ['png', 'apng', 'webp', 'webp-still', 'gif']

/** Timing operations: they need something that moves. */
export const TIMING_OPS: readonly StepOp[] = [
  'trim',
  'fps',
  'speed',
  'reverse',
  'boomerang',
  'interpolate',
  'fade'
]

/** Sound operations: only for MP4 and WebM. */
export const AUDIO_OPS: readonly StepOp[] = ['mute', 'volume', 'audio']

/**
 * Steps after which a clip's own sound can't be kept (it no longer lines up
 * with the picture): it's dropped, and the panel and the chat's card say so.
 */
export const SOUND_DROP_OPS: readonly StepOp[] = ['speed', 'reverse', 'boomerang', 'interpolate']

/** A still output from something that moves: which frame(s). */
export type StillPick =
  | { mode: 'at'; atMs: number }
  /** This many frames, evenly spread (each a new image). */
  | { mode: 'frames'; count: number }
  /** One picture of frames in a grid. */
  | { mode: 'sheet'; cols: number; rows: number }

export interface RecipeOutput {
  format: OutputFormat
  /** GIF / WebP / APNG: plays in all (0: forever). Videos: how many times the clip repeats in the file (1–10). Stills: 1. */
  plays: number
  /** WebP: 0–100 (lossy), and lossless. JPEG, AVIF, videos: 0–100. */
  quality?: number
  lossless?: boolean
  /** GIF: colours in its palette (2–256). */
  colors?: number
  /** GIF: how missing colours are mixed. */
  dither?: Dither
  /** WebP, PNG, APNG: 0 (fast) – 6 (smallest). */
  compression?: number
  /** Fit under this many MB (tries a few times with less quality, colours or size). */
  maxMb?: number
  /** Stills from something that moves. */
  pick?: StillPick
}

/**
 * What a recipe is made from. Left out for the 7a kinds: one input is
 * `convert` (an animation, a video or a still), two or more are `frames`.
 */
export type RecipeKind = 'convert' | 'frames' | 'join' | 'stack' | 'svg'

export interface SvgRender {
  /** Width of the rendered picture (height follows the SVG's shape). */
  width: number
  /** 0: a still. Else the animation's length rendered. */
  durationMs: number
  /** Frames per second rendered (animations). */
  fps: number
}

export interface Recipe {
  /** join, stack, svg (left out: convert or frames, by the number of inputs). */
  kind?: 'join' | 'stack' | 'svg'
  /** One image, 2–60 stills (frames, in this order), 2–10 clips (join), 2–4 (stack). */
  inputs: string[]
  /** Frames: each frame's length (ms). */
  frameMs?: number
  /** Frames: cross-fade between them (ms; a slideshow). */
  crossfadeMs?: number
  /** Stack: side by side, one above the other, or a 2 × 2 grid. */
  layout?: Layout
  /** SVG: how it's rendered. */
  svg?: SvgRender
  steps: RecipeStep[]
  output: RecipeOutput
}

export const LIMITS = {
  frames: { min: 2, max: 60 },
  join: { min: 2, max: 10 },
  stack: { min: 2, max: 4 },
  frameMs: { min: 20, max: 10_000 },
  crossfadeMs: { min: 0, max: 5_000 },
  fps: { min: 1, max: 60 },
  width: { min: 16, max: 4096 },
  svgWidth: { min: 16, max: 8192 },
  svgDurationMs: { min: 100, max: 60_000 },
  svgFrames: 600,
  /**
   * All of an animated SVG's frames together (each is written as a PNG before
   * it's encoded): at most this many pixels, about 1.2 GB of frames at worst.
   */
  svgFramePixels: 300_000_000,
  plays: { min: 0, max: 100 },
  repeat: { min: 1, max: 10 },
  quality: { min: 0, max: 100 },
  compression: { min: 0, max: 6 },
  colors: { min: 2, max: 256 },
  maxMb: { min: 0.1, max: 100 },
  speed: { min: 0.25, max: 4 },
  fadeMs: { min: 0, max: 10_000 },
  captionChars: 200,
  /** Colour to transparent: % (ffmpeg's similarity 0.01–1 and blend 0–1). */
  similarity: { min: 1, max: 100 },
  blend: { min: 0, max: 100 },
  captionLines: 3,
  sizePct: { min: 2, max: 20 },
  widthPct: { min: 5, max: 50 },
  extract: { min: 2, max: 60 },
  sheetCols: { min: 1, max: 8 },
  sheetRows: { min: 1, max: 8 },
  /** Reverse and boomerang hold every frame in memory. */
  reverseMs: 20_000,
  durationMs: 10 * 60_000,
  /** Sound (Phase 9b): volume in dB, an audio track's fades and where it starts. */
  volumeDb: { min: -30, max: 20 },
  audioFadeMs: { min: 0, max: 5_000 },
  audioStartMs: { min: 0, max: 10 * 60_000 },
  /** An audio file you add: at most this large and this long. */
  audioBytes: 100 * 1024 * 1024,
  audioMs: 10 * 60_000
} as const

export class RecipeError extends Error {}

const num = (v: unknown, what: string, min: number, max: number, int = true): number => {
  if (typeof v !== 'number' || !Number.isFinite(v))
    throw new RecipeError(`${what} must be a number.`)
  const n = int ? Math.round(v) : Math.round(v * 100) / 100
  if (n < min || n > max) throw new RecipeError(`${what} must be between ${min} and ${max}.`)
  return n
}

const oneOf = <T extends string>(v: unknown, list: readonly T[], what: string): T => {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v))
    throw new RecipeError(`${what} must be one of: ${list.join(', ')}.`)
  return v as T
}

const bool = (v: unknown): boolean => v === true

const ID = /^[A-Za-z0-9-]{1,80}$/

const color = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v))
    throw new RecipeError(`${what} must be a colour like #ffcc00.`)
  return v.toLowerCase()
}

/**
 * A caption's text, as kept: control characters out (line breaks kept, at
 * most three lines), at most 200 characters. It's written to a file for
 * ffmpeg, never put in its arguments, and ffmpeg is told not to expand
 * anything in it (`expansion=none`).
 */
export function captionText(v: unknown): string {
  if (typeof v !== 'string') throw new RecipeError('A caption needs text.')
  const lines = v
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, '')
    .split('\n')
    .map((l) => l.trimEnd())
  while (lines.length && !lines[lines.length - 1]) lines.pop()
  const text = lines.join('\n').trim()
  if (!text) throw new RecipeError('A caption needs text.')
  if (lines.length > LIMITS.captionLines)
    throw new RecipeError(`A caption can have at most ${LIMITS.captionLines} lines.`)
  if ([...text].length > LIMITS.captionChars)
    throw new RecipeError(`A caption can have at most ${LIMITS.captionChars} characters.`)
  return text
}

function checkStep(st: Record<string, unknown>): RecipeStep {
  switch (st.op) {
    case 'trim': {
      const startMs = num(st.startMs, 'Start', 0, LIMITS.durationMs)
      const endMs = num(st.endMs, 'End', 1, LIMITS.durationMs)
      if (endMs <= startMs) throw new RecipeError('The end must be after the start.')
      return { op: 'trim', startMs, endMs }
    }
    case 'fps':
      return { op: 'fps', fps: num(st.fps, 'FPS', LIMITS.fps.min, LIMITS.fps.max) }
    case 'scale':
      return { op: 'scale', width: num(st.width, 'Width', LIMITS.width.min, LIMITS.width.max) }
    case 'crop':
      return { op: 'crop', aspect: oneOf(st.aspect, ASPECTS, 'Crop') }
    case 'rotate': {
      const deg = num(st.deg, 'Rotate', 90, 270)
      if (deg !== 90 && deg !== 180 && deg !== 270)
        throw new RecipeError('Rotate must be 90, 180 or 270.')
      return { op: 'rotate', deg }
    }
    case 'flip': {
      const h = bool(st.h)
      const v = bool(st.v)
      if (!h && !v) throw new RecipeError('Flip needs a direction.')
      return { op: 'flip', h, v }
    }
    case 'letterbox':
      return {
        op: 'letterbox',
        aspect: oneOf(st.aspect, ASPECTS, 'Letterbox'),
        color: color(st.color ?? '#000000', 'The bars’ colour')
      }
    case 'speed':
      return {
        op: 'speed',
        factor: num(st.factor, 'Speed', LIMITS.speed.min, LIMITS.speed.max, false)
      }
    case 'reverse':
      return { op: 'reverse' }
    case 'boomerang':
      return { op: 'boomerang' }
    case 'interpolate':
      return {
        op: 'interpolate',
        fps: num(st.fps, 'Smooth to', 2, LIMITS.fps.max),
        mode: oneOf(st.mode ?? 'blend', ['blend', 'motion'] as const, 'Smoothing')
      }
    case 'fade': {
      const inMs = num(st.inMs ?? 0, 'Fade in', LIMITS.fadeMs.min, LIMITS.fadeMs.max)
      const outMs = num(st.outMs ?? 0, 'Fade out', LIMITS.fadeMs.min, LIMITS.fadeMs.max)
      if (!inMs && !outMs) throw new RecipeError('A fade needs a length.')
      return { op: 'fade', inMs, outMs }
    }
    case 'colorkey':
      return {
        op: 'colorkey',
        color: color(st.color, 'The colour to make transparent'),
        similarity: num(
          st.similarity ?? 10,
          'Tolerance',
          LIMITS.similarity.min,
          LIMITS.similarity.max
        ),
        blend: num(st.blend ?? 0, 'Edge softness', LIMITS.blend.min, LIMITS.blend.max)
      }
    case 'look':
      return {
        op: 'look',
        brightness: num(st.brightness ?? 0, 'Brightness', -1, 1, false),
        contrast: num(st.contrast ?? 1, 'Contrast', 0, 2, false),
        saturation: num(st.saturation ?? 1, 'Saturation', 0, 3, false),
        grayscale: bool(st.grayscale),
        sharpen: num(st.sharpen ?? 0, 'Sharpen', 0, 2, false),
        blur: num(st.blur ?? 0, 'Blur', 0, 20, false)
      }
    case 'caption': {
      const font = oneOf(st.font ?? 'segoe', Object.keys(FONTS) as FontId[], 'Font')
      return {
        op: 'caption',
        text: captionText(st.text),
        font,
        sizePct: num(st.sizePct ?? 8, 'Text size', LIMITS.sizePct.min, LIMITS.sizePct.max),
        color: color(st.color ?? '#ffffff', 'The text’s colour'),
        position: oneOf(st.position ?? 'bottom', POSITIONS, 'Position'),
        box: bool(st.box)
      }
    }
    case 'mute':
      return { op: 'mute' }
    case 'volume': {
      const db = num(st.db, 'Volume', LIMITS.volumeDb.min, LIMITS.volumeDb.max)
      if (!db) throw new RecipeError('A volume change needs a number of dB other than 0.')
      return { op: 'volume', db }
    }
    case 'audio': {
      if (typeof st.assetId !== 'string' || !ID.test(st.assetId))
        throw new RecipeError('Pick an audio file for the sound.')
      const fade = (v: unknown, what: string): number =>
        num(v ?? 0, what, LIMITS.audioFadeMs.min, LIMITS.audioFadeMs.max)
      return {
        op: 'audio',
        assetId: st.assetId,
        startMs: num(st.startMs ?? 0, 'Start', LIMITS.audioStartMs.min, LIMITS.audioStartMs.max),
        fadeInMs: fade(st.fadeInMs, 'Sound fade in'),
        fadeOutMs: fade(st.fadeOutMs, 'Sound fade out'),
        db: num(st.db ?? 0, 'Volume', LIMITS.volumeDb.min, LIMITS.volumeDb.max)
      }
    }
    case 'watermark': {
      if (typeof st.assetId !== 'string' || !ID.test(st.assetId))
        throw new RecipeError('Pick an image for the watermark.')
      return {
        op: 'watermark',
        assetId: st.assetId,
        position: oneOf(st.position ?? 'bottom-right', POSITIONS, 'Position'),
        widthPct: num(
          st.widthPct ?? 20,
          'Watermark size',
          LIMITS.widthPct.min,
          LIMITS.widthPct.max
        ),
        opacity: num(st.opacity ?? 1, 'Opacity', 0, 1, false)
      }
    }
    default:
      throw new RecipeError(`“${String(st.op)}” isn’t an operation the app has.`)
  }
}

function checkPick(raw: unknown): StillPick | undefined {
  if (raw === undefined || raw === null) return undefined
  const p = raw as Record<string, unknown>
  switch (p.mode) {
    case 'at':
      return { mode: 'at', atMs: num(p.atMs ?? 0, 'Frame at', 0, LIMITS.durationMs) }
    case 'frames':
      return {
        mode: 'frames',
        count: num(p.count, 'Frames to keep', LIMITS.extract.min, LIMITS.extract.max)
      }
    case 'sheet': {
      const cols = num(p.cols, 'Columns', LIMITS.sheetCols.min, LIMITS.sheetCols.max)
      const rows = num(p.rows, 'Rows', LIMITS.sheetRows.min, LIMITS.sheetRows.max)
      if (cols * rows < 2) throw new RecipeError('A contact sheet needs at least two frames.')
      return { mode: 'sheet', cols, rows }
    }
    default:
      throw new RecipeError('Pick which frame to keep.')
  }
}

/** The kind of a checked recipe (convert / frames when it isn't written). */
export function kindOf(r: Pick<Recipe, 'kind' | 'inputs'>): RecipeKind {
  return r.kind ?? (r.inputs.length > 1 ? 'frames' : 'convert')
}

/** The output's frame rate set by the recipe (fps or interpolate), if any. */
export function setFps(steps: RecipeStep[]): number | undefined {
  for (const s of steps) if (s.op === 'fps' || s.op === 'interpolate') return s.fps
  return undefined
}

/** A recipe as data from anywhere (the window, the chat's tool), checked; or a RecipeError. */
export function checkRecipe(raw: unknown): Recipe {
  if (!raw || typeof raw !== 'object') throw new RecipeError('Not a conversion.')
  const r = raw as Record<string, unknown>
  const inputs = r.inputs
  if (!Array.isArray(inputs) || !inputs.length) throw new RecipeError('Pick what to convert.')
  if (inputs.length > LIMITS.frames.max)
    throw new RecipeError(`At most ${LIMITS.frames.max} frames.`)
  for (const id of inputs)
    if (typeof id !== 'string' || !ID.test(id)) throw new RecipeError('Not an image id.')
  const kindRaw = r.kind ?? undefined
  if (kindRaw !== undefined && kindRaw !== 'join' && kindRaw !== 'stack' && kindRaw !== 'svg')
    throw new RecipeError('Not a kind of conversion the app has.')
  const kind = kindOf({ kind: kindRaw as Recipe['kind'], inputs: inputs as string[] })
  const count = (min: number, max: number, what: string): void => {
    if (inputs.length < min || inputs.length > max)
      throw new RecipeError(`${what} takes ${min}–${max} images.`)
  }
  if (kind === 'join') count(LIMITS.join.min, LIMITS.join.max, 'Join')
  if (kind === 'stack') count(LIMITS.stack.min, LIMITS.stack.max, 'Side by side')
  if (kind === 'svg') count(1, 1, 'SVG')

  const out = r.output as Record<string, unknown> | undefined
  if (!out || typeof out.format !== 'string' || !(out.format in OUTPUTS))
    throw new RecipeError('Pick an output format.')
  const format = out.format as OutputFormat
  const spec = OUTPUTS[format]
  const plays = spec.still
    ? 1
    : spec.loops
      ? num(out.plays ?? 0, 'Plays', LIMITS.plays.min, LIMITS.plays.max)
      : num(out.plays ?? 1, 'Repeat', LIMITS.repeat.min, LIMITS.repeat.max)
  const output: RecipeOutput = { format, plays }
  if (spec.quality) {
    output.quality = num(out.quality ?? 80, 'Quality', LIMITS.quality.min, LIMITS.quality.max)
    output.lossless = out.lossless === true
  } else if (spec.lossy === 'default')
    output.quality = num(
      out.quality ?? (format === 'avif' ? 60 : 85),
      'Quality',
      LIMITS.quality.min,
      LIMITS.quality.max
    )
  else if (spec.lossy === 'optional' && out.quality !== undefined && out.quality !== null)
    output.quality = num(out.quality, 'Quality', LIMITS.quality.min, LIMITS.quality.max)
  if (format === 'gif') {
    if (out.colors !== undefined && out.colors !== null)
      output.colors = num(out.colors, 'Colours', LIMITS.colors.min, LIMITS.colors.max)
    if (out.dither !== undefined && out.dither !== null)
      output.dither = oneOf(out.dither, DITHERS, 'Dithering')
  }
  if (spec.compression && out.compression !== undefined && out.compression !== null)
    output.compression = num(
      out.compression,
      'Compression',
      LIMITS.compression.min,
      LIMITS.compression.max
    )
  if (out.maxMb !== undefined && out.maxMb !== null)
    output.maxMb = num(out.maxMb, 'Fit under', LIMITS.maxMb.min, LIMITS.maxMb.max, false)
  const pick = spec.still ? checkPick(out.pick) : undefined
  if (pick) output.pick = pick
  // The AVIF muxer writes one picture per file.
  if (format === 'avif' && pick?.mode === 'frames')
    throw new RecipeError('Extract frames as PNG, JPEG or WebP.')

  const steps: RecipeStep[] = []
  const seen = new Set<string>()
  for (const s of Array.isArray(r.steps) ? r.steps : []) {
    const st = s as Record<string, unknown>
    if (typeof st?.op !== 'string') throw new RecipeError('A step has no operation.')
    if (seen.has(st.op)) throw new RecipeError(`“${st.op}” is there twice.`)
    seen.add(st.op)
    steps.push(checkStep(st))
  }
  const recipe: Recipe = {
    ...(kind === 'join' || kind === 'stack' || kind === 'svg' ? { kind } : {}),
    inputs: [...inputs] as string[],
    steps,
    output
  }
  if (seen.has('reverse') && seen.has('boomerang'))
    throw new RecipeError('Pick reverse or boomerang, not both.')
  if (seen.has('fps') && seen.has('interpolate'))
    throw new RecipeError('Smoothing sets the frame rate: leave out the frame rate.')
  // Sound: only MP4 and WebM have it; one way to set it at a time.
  const sound = steps.find((s) => AUDIO_OPS.includes(s.op))
  if (sound && !audioNeedOf(format))
    throw new RecipeError(
      `${spec.label} has no sound: mute, volume and an audio track are for MP4 and WebM.`
    )
  if (seen.has('audio') && (seen.has('mute') || seen.has('volume')))
    throw new RecipeError(
      'The audio track replaces the clip’s sound: set its volume there, and leave out mute and volume.'
    )
  // Colour to transparent needs an output that keeps transparency.
  if (seen.has('colorkey') && !ALPHA_OUTPUTS.includes(format))
    throw new RecipeError(
      'Colour to transparent needs PNG, APNG, WebP or GIF: the others have no transparency.'
    )
  if (seen.has('mute') && seen.has('volume'))
    throw new RecipeError('Pick mute or a volume change, not both.')
  const fps = setFps(steps)
  // GIF can't show frames shorter than 20 ms (browsers show them at 100 ms).
  if (format === 'gif' && fps && fps > 50)
    throw new RecipeError('A GIF can’t show more than 50 frames per second.')

  // A still output has no timing (only which part it's taken from).
  if (spec.still) {
    const timing = steps.find((s) => s.op !== 'trim' && TIMING_OPS.includes(s.op))
    if (timing) throw new RecipeError(`“${timing.op}” is for animations, not a still.`)
    if (kind === 'frames' || kind === 'join')
      throw new RecipeError(`${kind === 'join' ? 'Joined clips' : 'Frames'} make an animation.`)
  } else if (kind === 'svg' && !(r.svg as Record<string, unknown> | undefined)?.durationMs)
    throw new RecipeError('Give the animation a length, or pick a still format.')

  if (kind === 'frames') {
    if (inputs.length < LIMITS.frames.min) throw new RecipeError('Pick at least two frames.')
    recipe.frameMs = num(r.frameMs ?? 200, 'Frame length', LIMITS.frameMs.min, LIMITS.frameMs.max)
    const crossfadeMs = num(
      r.crossfadeMs ?? 0,
      'Cross-fade',
      LIMITS.crossfadeMs.min,
      LIMITS.crossfadeMs.max
    )
    if (crossfadeMs) {
      if (crossfadeMs >= recipe.frameMs)
        throw new RecipeError('The cross-fade must be shorter than each frame.')
      recipe.crossfadeMs = crossfadeMs
    }
    // Every still must last at least one frame of the output, or it's lost
    // (videos are made at 30 fps unless you pick a rate; cross-fades too).
    const rate = fps ?? (spec.media === 'video' || crossfadeMs ? 30 : null)
    if (rate && recipe.frameMs < Math.ceil(1000 / rate))
      throw new RecipeError(
        `At ${rate} frames per second each frame must last at least ${Math.ceil(1000 / rate)} ms: make the frames longer, or pick a higher frame rate.`
      )
    if (seen.has('trim'))
      throw new RecipeError('Trim isn’t for frames: leave the frames out instead.')
  }
  if (kind === 'stack') recipe.layout = oneOf(r.layout ?? 'row', LAYOUTS, 'Layout')
  if (kind === 'stack' && recipe.layout === 'grid' && inputs.length < 3)
    throw new RecipeError('A grid takes 3 or 4 images.')
  if ((kind === 'stack' || kind === 'svg') && seen.has('trim'))
    throw new RecipeError(
      kind === 'svg'
        ? 'Set the SVG animation’s length instead of trimming it.'
        : 'Trim each clip first.'
    )
  if (kind === 'svg') {
    const s = (r.svg ?? {}) as Record<string, unknown>
    const durationMs = spec.still
      ? 0
      : num(s.durationMs, 'Length', LIMITS.svgDurationMs.min, LIMITS.svgDurationMs.max)
    const sfps = durationMs ? num(s.fps ?? 24, 'FPS', LIMITS.fps.min, LIMITS.fps.max) : 0
    if (durationMs && Math.ceil((durationMs * sfps) / 1000) > LIMITS.svgFrames)
      throw new RecipeError(
        `At most ${LIMITS.svgFrames} frames: make it shorter, or pick fewer frames per second.`
      )
    recipe.svg = {
      width: num(s.width ?? 1024, 'Width', LIMITS.svgWidth.min, LIMITS.svgWidth.max),
      durationMs,
      fps: sfps
    }
    if (spec.still && output.pick) delete output.pick
  }
  return recipe
}

/** Does the recipe change the picture's timing (it needs an animation)? */
export function hasTiming(r: Recipe): boolean {
  return r.steps.some((s) => TIMING_OPS.includes(s.op))
}

/** A conversion as the window sees it. */
export interface ConvertJob {
  id: string
  state: 'running' | 'done' | 'failed' | 'cancelled'
  /** 0–1. */
  progress: number
  /** What it makes ("Animated WebP"). */
  label: string
  inputs: string[]
  /** The first new image (extracted frames: the first of them). */
  assetId?: string
  /** Every new image (extracted frames: several). */
  assetIds?: string[]
  /** Waiting for another conversion to finish. */
  queued?: boolean
  /** Fit under N MB: it didn't fit (the closest was kept). */
  note?: string
  error?: string
  startedAt: number
}

/** Conversion defaults (Settings → Video & animation). */
export interface AnimationSettings {
  format: OutputFormat
  /** 0: keep the source's. */
  fps: number
  /** 0: keep the source's. */
  width: number
  /** GIF / WebP: plays in all (0: forever). */
  plays: number
  /** Videos: repeats in the file. */
  repeat: number
  webpQuality: number
  webpLossless: boolean
  /** Frames from stills: each one's length. */
  frameMs: number
}

export const DEFAULT_ANIMATION: AnimationSettings = {
  format: 'webp',
  fps: 0,
  width: 0,
  plays: 0,
  repeat: 1,
  webpQuality: 80,
  webpLossless: false,
  frameMs: 200
}

/** The recipe for these options (trim: ms; frames: stills in order). */
export function recipeOf(
  inputs: string[],
  o: AnimationSettings,
  trim?: { startMs: number; endMs: number } | null
): Recipe {
  const steps: RecipeStep[] = []
  if (trim && inputs.length === 1) steps.push({ op: 'trim', ...trim })
  if (o.fps) steps.push({ op: 'fps', fps: o.fps })
  if (o.width) steps.push({ op: 'scale', width: o.width })
  const spec = OUTPUTS[o.format]
  return {
    inputs,
    ...(inputs.length > 1 ? { frameMs: o.frameMs } : {}),
    steps,
    output: {
      format: o.format,
      plays: spec.loops ? o.plays : o.repeat,
      ...(spec.quality ? { quality: o.webpQuality, lossless: o.webpLossless } : {})
    }
  }
}
