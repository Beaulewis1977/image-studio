// A conversion "recipe" (Phase 7): what to make from which images, as data.
// It is checked against an allow-list (each operation, each value's range)
// and only then turned into ffmpeg's arguments by the main process
// (media/recipe-args.ts); nobody, you or the AI, ever gives ffmpeg a command
// line. Phase 7b adds operations (crop, speed, captions…) and outputs (APNG,
// stills, AVIF) by adding entries to OPS / OUTPUTS here and their builders
// there; the chat's convert_media tool will send recipes like these.

/** Outputs in 7a. 7b adds apng, png, jpeg, webp-still, avif. */
export type OutputFormat = 'gif' | 'webp' | 'mp4' | 'webm-vp9' | 'webm-av1'

export interface OutputSpec {
  label: string
  ext: string
  mime: string
  media: 'image' | 'video'
  /** The encoder it needs (FfmpegEncoders key). */
  needs: 'gif' | 'webp' | 'h264' | 'vp9' | 'av1'
  /** It can loop by itself (GIF, WebP); videos repeat instead. */
  loops: boolean
  /** Has the WebP quality / lossless settings. */
  quality?: boolean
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
    quality: true
  },
  mp4: {
    label: 'MP4 (H.264)',
    ext: 'mp4',
    mime: 'video/mp4',
    media: 'video',
    needs: 'h264',
    loops: false
  },
  'webm-vp9': {
    label: 'WebM (VP9)',
    ext: 'webm',
    mime: 'video/webm',
    media: 'video',
    needs: 'vp9',
    loops: false
  },
  'webm-av1': {
    label: 'WebM (AV1)',
    ext: 'webm',
    mime: 'video/webm',
    media: 'video',
    needs: 'av1',
    loops: false
  }
}

/** The operations in 7a (7b adds more). Each has fixed, checked values. */
export type RecipeStep =
  /** Keep only this part (ms from the start). */
  | { op: 'trim'; startMs: number; endMs: number }
  /** Frames per second of the output. */
  | { op: 'fps'; fps: number }
  /** The output's width (height follows; the aspect ratio is kept). */
  | { op: 'scale'; width: number }

export interface RecipeOutput {
  format: OutputFormat
  /** GIF / WebP: plays in all (0: forever). Videos: how many times the clip repeats in the file (1–10). */
  plays: number
  /** WebP: 0–100 (lossy), and lossless. */
  quality?: number
  lossless?: boolean
}

export interface Recipe {
  /** One animation, or 2–60 stills (frames, in this order). */
  inputs: string[]
  /** Stills: each frame's length (ms). */
  frameMs?: number
  steps: RecipeStep[]
  output: RecipeOutput
}

export const LIMITS = {
  frames: { min: 2, max: 60 },
  frameMs: { min: 20, max: 10_000 },
  fps: { min: 1, max: 60 },
  width: { min: 16, max: 4096 },
  plays: { min: 0, max: 100 },
  repeat: { min: 1, max: 10 },
  quality: { min: 0, max: 100 },
  durationMs: 10 * 60_000
} as const

export class RecipeError extends Error {}

const num = (v: unknown, what: string, min: number, max: number, int = true): number => {
  if (typeof v !== 'number' || !Number.isFinite(v))
    throw new RecipeError(`${what} must be a number.`)
  const n = int ? Math.round(v) : v
  if (n < min || n > max) throw new RecipeError(`${what} must be between ${min} and ${max}.`)
  return n
}

/** A recipe as data from anywhere (the window, later the chat's tool), checked; or a RecipeError. */
export function checkRecipe(raw: unknown): Recipe {
  if (!raw || typeof raw !== 'object') throw new RecipeError('Not a conversion.')
  const r = raw as Record<string, unknown>
  const inputs = r.inputs
  if (!Array.isArray(inputs) || !inputs.length) throw new RecipeError('Pick what to convert.')
  if (inputs.length > LIMITS.frames.max)
    throw new RecipeError(`At most ${LIMITS.frames.max} frames.`)
  for (const id of inputs)
    if (typeof id !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(id))
      throw new RecipeError('Not an image id.')
  const out = r.output as Record<string, unknown> | undefined
  if (!out || typeof out.format !== 'string' || !(out.format in OUTPUTS))
    throw new RecipeError('Pick an output format.')
  const format = out.format as OutputFormat
  const spec = OUTPUTS[format]
  const plays = spec.loops
    ? num(out.plays ?? 0, 'Plays', LIMITS.plays.min, LIMITS.plays.max)
    : num(out.plays ?? 1, 'Repeat', LIMITS.repeat.min, LIMITS.repeat.max)
  const output: RecipeOutput = { format, plays }
  if (spec.quality) {
    output.quality = num(out.quality ?? 80, 'Quality', LIMITS.quality.min, LIMITS.quality.max)
    output.lossless = out.lossless === true
  }
  const steps: RecipeStep[] = []
  const seen = new Set<string>()
  for (const s of Array.isArray(r.steps) ? r.steps : []) {
    const st = s as Record<string, unknown>
    if (typeof st?.op !== 'string') throw new RecipeError('A step has no operation.')
    if (seen.has(st.op)) throw new RecipeError(`“${st.op}” is there twice.`)
    seen.add(st.op)
    if (st.op === 'trim') {
      const startMs = num(st.startMs, 'Start', 0, LIMITS.durationMs)
      const endMs = num(st.endMs, 'End', 1, LIMITS.durationMs)
      if (endMs <= startMs) throw new RecipeError('The end must be after the start.')
      steps.push({ op: 'trim', startMs, endMs })
    } else if (st.op === 'fps')
      steps.push({ op: 'fps', fps: num(st.fps, 'FPS', LIMITS.fps.min, LIMITS.fps.max) })
    else if (st.op === 'scale')
      steps.push({ op: 'scale', width: num(st.width, 'Width', LIMITS.width.min, LIMITS.width.max) })
    else throw new RecipeError(`“${st.op}” isn’t an operation the app has.`)
  }
  const recipe: Recipe = { inputs: [...inputs] as string[], steps, output }
  const fpsStep = steps.find((s) => s.op === 'fps')
  // GIF can't show frames shorter than 20 ms (browsers show them at 100 ms).
  if (format === 'gif' && fpsStep && fpsStep.fps > 50)
    throw new RecipeError('A GIF can’t show more than 50 frames per second.')
  if (inputs.length > 1) {
    if (inputs.length < LIMITS.frames.min) throw new RecipeError('Pick at least two frames.')
    recipe.frameMs = num(r.frameMs ?? 200, 'Frame length', LIMITS.frameMs.min, LIMITS.frameMs.max)
    // Every still must last at least one frame of the output, or it's lost
    // (videos are made at 30 fps unless you pick a rate).
    const fps = fpsStep?.fps ?? (spec.media === 'video' ? 30 : null)
    if (fps && recipe.frameMs < Math.ceil(1000 / fps))
      throw new RecipeError(
        `At ${fps} frames per second each frame must last at least ${Math.ceil(1000 / fps)} ms: make the frames longer, or pick a higher frame rate.`
      )
    if (seen.has('trim'))
      throw new RecipeError('Trim isn’t for frames: leave the frames out instead.')
  }
  return recipe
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
  assetId?: string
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
