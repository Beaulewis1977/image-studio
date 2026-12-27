// What a checked recipe will make (Phase 7b): its size, length, frame rate
// and number of files, from what the app knows about its inputs (their
// records). The window shows it as the live estimate, the main process uses
// it for progress, fades and overlay sizes, and it refuses what can't be
// made (an animation step on a still, a clip too long to reverse, a result
// over ten minutes). Pure: no files, no ffmpeg.

import {
  audioNeedOf,
  AUDIO_OPS,
  kindOf,
  LIMITS,
  OUTPUTS,
  RecipeError,
  setFps,
  SOUND_DROP_OPS,
  TIMING_OPS,
  type Aspect,
  type OutputFormat,
  type Recipe,
  type RecipeOutput,
  type RecipeStep,
  type StillPick
} from './recipe'
import type { Asset } from './entities'

/** An asset as the plan sees it (its record). */
export function planInputOf(
  a: Pick<Asset, 'width' | 'height' | 'media' | 'animated' | 'durationMs' | 'frames'> &
    Partial<Pick<Asset, 'fps' | 'audio'>>
): PlanInput {
  const moving = a.media === 'video' || !!a.animated
  return {
    width: a.width ?? 1024,
    height: a.height ?? 1024,
    moving,
    ...(a.media === 'video' && a.audio ? { audio: true } : {}),
    ...(moving && a.durationMs ? { durationMs: a.durationMs } : {}),
    // A video's own rate (read with ffmpeg); an animation's from its frames.
    ...(moving && a.fps
      ? { fps: a.fps }
      : moving && a.frames && a.durationMs
        ? { fps: Math.round((a.frames * 1000 * 10) / a.durationMs) / 10 }
        : {})
  }
}

/** An input as the app knows it (from its asset record). */
export interface PlanInput {
  width: number
  height: number
  /** It moves (an animation or a video). */
  moving: boolean
  /** One play, in ms (moving only). */
  durationMs?: number
  /** Its frame rate, when known. */
  fps?: number
  /** A video with a sound track (Phase 9b). */
  audio?: boolean
}

/**
 * The result's sound (Phase 9b): none, the clip's own (kept through trim and
 * fade), or an audio track you added.
 */
export type Sound = 'none' | 'clip' | 'track'

export interface Plan {
  width: number
  height: number
  /** The output file's length (a video with repeats: all of them); 0 for a still. */
  durationMs: number
  fps: number
  /** Frames in the output (1 for a still). */
  frames: number
  moving: boolean
  /** How many new images it makes (extracted frames: several). */
  files: number
  /** Before the output's picks and repeats: the picture each step sees last (for overlays). */
  frame: { width: number; height: number; durationMs: number }
  sound: Sound
  /** Why a clip's own sound isn't in the result (shown in the panel and the chat's card). */
  soundNote?: string
}

const DROP_WORDS: Partial<Record<RecipeStep['op'], string>> = {
  speed: 'a speed change',
  reverse: 'reverse',
  boomerang: 'boomerang',
  interpolate: 'smoothing'
}

/**
 * The result's sound, and why a clip's own sound is dropped (null: nothing to
 * say). A clip keeps its sound only through trim and fade, in MP4 and WebM;
 * speed, reverse, boomerang, smoothing, repeats, join and side by side drop it.
 */
export function soundOf(r: Recipe, ins: PlanInput[]): { sound: Sound; note?: string } {
  if (!audioNeedOf(r.output.format)) return { sound: 'none' }
  if (r.steps.some((s) => s.op === 'audio')) return { sound: 'track' }
  const kind = kindOf(r)
  const any = ins.some((i) => i.audio)
  const muted = r.steps.some((s) => s.op === 'mute')
  const drop = (why: string): { sound: Sound; note?: string } => ({
    sound: 'none',
    ...(any && !muted ? { note: `The clip’s sound is dropped: ${why} doesn’t keep it.` } : {})
  })
  if (kind === 'join') return drop('joining clips')
  if (kind === 'stack') return drop(r.layout === 'grid' ? 'a grid' : 'side by side')
  if (kind !== 'convert' || !ins[0]?.audio || muted) return { sound: 'none' }
  const step = r.steps.find((s) => SOUND_DROP_OPS.includes(s.op))
  if (step) return drop(DROP_WORDS[step.op] ?? step.op)
  if (r.output.plays > 1) return drop('repeating it')
  return { sound: 'clip' }
}

/** The step order the argument builder uses (and so the plan). */
export const STEP_ORDER = [
  'trim',
  'speed',
  'reverse',
  'boomerang',
  'fps',
  'interpolate',
  'crop',
  'rotate',
  'flip',
  'scale',
  'letterbox',
  'look',
  'colorkey',
  'caption',
  'watermark',
  'fade'
] as const

export const ratio = (a: Aspect): number => {
  const [w, h] = a.split(':').map(Number)
  return w / h
}

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)

/** A contact sheet's cell width (the whole sheet at most 4096 px wide). */
export function sheetCell(width: number, cols: number): number {
  return Math.max(16, Math.min(width, Math.floor(4096 / cols)))
}

/** Default rate for things made at a fixed rate: videos 30, else 20. */
const baseFps = (format: OutputFormat): number => (OUTPUTS[format].media === 'video' ? 30 : 20)

/** The plan, or a RecipeError saying why it can't be made. */
export function planOf(r: Recipe, ins: PlanInput[]): Plan {
  const spec = OUTPUTS[r.output.format]
  const video = spec.media === 'video'
  const kind = kindOf(r)
  if (ins.length !== r.inputs.length) throw new RecipeError('The inputs don’t match the recipe.')
  const stepFps = setFps(r.steps)
  let w: number
  let h: number
  let dur: number
  let fps: number
  let moving: boolean
  const first = ins[0]
  if (kind === 'convert') {
    moving = first.moving
    if (!moving && !spec.still)
      throw new RecipeError('That image doesn’t move: pick an animation, or two or more stills.')
    const timing = r.steps.find((s) => TIMING_OPS.includes(s.op))
    if (!moving && timing)
      throw new RecipeError(`That image doesn’t move, so “${timing.op}” can’t be used on it.`)
    w = first.width
    h = first.height
    dur = moving ? (first.durationMs ?? 1000) : 0
    // A video is always made at a fixed rate, 30 fps unless a step sets one
    // (buildArgs adds fps=30): a 3-frame GIF becomes 18 frames, not 3.
    fps = moving ? (video ? 30 : (first.fps ?? 10)) : 0
  } else if (kind === 'frames') {
    if (ins.some((i) => i.moving)) throw new RecipeError('Frames must be still images.')
    const frameMs = r.frameMs ?? 200
    const cf = r.crossfadeMs ?? 0
    // The stills are sized first (each to the first's shape, at its width).
    const scale = r.steps.find((s) => s.op === 'scale')
    w = scale?.op === 'scale' ? scale.width : first.width
    h =
      scale?.op === 'scale' ? Math.round((first.height * scale.width) / first.width) : first.height
    dur = frameMs * ins.length - cf * (ins.length - 1)
    fps = stepFps ?? (video || cf ? 30 : 1000 / frameMs)
    moving = true
  } else if (kind === 'join') {
    if (ins.some((i) => !i.moving)) throw new RecipeError('Join takes animations or videos only.')
    w = first.width
    h = first.height
    dur = ins.reduce((a, i) => a + (i.durationMs ?? 1000), 0)
    fps = stepFps ?? baseFps(r.output.format)
    moving = true
  } else if (kind === 'stack') {
    moving = first.moving
    if (ins.some((i) => i.moving !== moving))
      throw new RecipeError('Side by side takes all stills or all animations, not both.')
    if (!moving && !spec.still) throw new RecipeError('Stills side by side make a still.')
    if (moving && spec.still) throw new RecipeError('Animations side by side make an animation.')
    if (r.layout === 'row') {
      h = first.height
      w = ins.reduce((a, i) => a + Math.round((i.width * h) / i.height), 0)
    } else if (r.layout === 'column') {
      w = first.width
      h = ins.reduce((a, i) => a + Math.round((i.height * w) / i.width), 0)
    } else {
      w = first.width * 2
      h = first.height * Math.ceil(ins.length / 2)
    }
    // It ends with the shortest.
    dur = moving ? Math.min(...ins.map((i) => i.durationMs ?? 1000)) : 0
    fps = moving ? (stepFps ?? baseFps(r.output.format)) : 0
  } else {
    const s = r.svg!
    w = s.width
    // (Its own shape may be under a pixel wide: a viewBox of 0.5 × 0.25.)
    h = Math.max(1, Math.round((s.width * first.height) / (first.width || 1)))
    dur = s.durationMs
    fps = s.fps
    moving = dur > 0
    // Every frame is written to disk before it's encoded (review 3 of PR #20).
    const frames = moving ? Math.ceil((dur * fps) / 1000) : 1
    if (moving && frames * w * h > LIMITS.svgFramePixels)
      throw new RecipeError(
        `That many frames at ${w} × ${h} is too much to draw: make it smaller, shorter or fewer frames per second.`
      )
  }
  for (const op of STEP_ORDER) {
    const s = r.steps.find((x) => x.op === op)
    if (!s || (kind === 'frames' && op === 'scale')) continue
    switch (s.op) {
      case 'trim':
        if (s.startMs >= dur) throw new RecipeError('The trim starts after the end.')
        dur = Math.min(s.endMs, dur) - s.startMs
        break
      case 'speed':
        dur = dur / s.factor
        break
      case 'reverse':
      case 'boomerang':
        if (dur > LIMITS.reverseMs)
          throw new RecipeError(
            `${s.op === 'reverse' ? 'Reverse' : 'Boomerang'} takes at most ${LIMITS.reverseMs / 1000} s: trim it first.`
          )
        if (s.op === 'boomerang') dur *= 2
        break
      case 'fps':
      case 'interpolate':
        fps = s.fps
        break
      case 'crop': {
        const a = ratio(s.aspect)
        if (w / h > a) w = Math.floor(h * a)
        else h = Math.floor(w / a)
        break
      }
      case 'rotate':
        if (s.deg !== 180) [w, h] = [h, w]
        break
      case 'scale':
        h = Math.max(1, Math.round((h * s.width) / w))
        w = s.width
        break
      case 'letterbox': {
        const a = ratio(s.aspect)
        if (w / h < a) w = Math.ceil(h * a)
        else h = Math.ceil(w / a)
        break
      }
      default:
        break
    }
  }
  if (video) {
    w = even(w)
    h = even(h)
  }
  const frame = { width: w, height: h, durationMs: Math.round(dur) }
  let files = 1
  if (spec.still && moving) {
    const p = r.output.pick ?? { mode: 'at', atMs: 0 }
    if (p.mode === 'at' && p.atMs > dur) throw new RecipeError('That frame is after the end.')
    if (p.mode === 'frames') files = p.count
    if (p.mode === 'sheet') {
      const cell = sheetCell(w, p.cols)
      h = Math.max(1, Math.round((h * cell) / w)) * p.rows
      w = cell * p.cols
    }
  }
  const outDur = spec.still ? 0 : dur * (video ? r.output.plays : 1)
  if (outDur > LIMITS.durationMs)
    throw new RecipeError(`The result would be over ${LIMITS.durationMs / 60_000} minutes long.`)
  const { sound, note } = soundOf(r, ins)
  // A volume change needs the clip's own sound in the result.
  if (sound !== 'clip' && r.steps.some((s) => s.op === 'volume'))
    throw new RecipeError(
      note
        ? `${note} Leave out the volume change.`
        : 'There’s no sound to change the volume of: that clip has none.'
    )
  return {
    width: w,
    height: h,
    durationMs: Math.round(outDur),
    fps: spec.still ? 0 : fps,
    frames: spec.still ? 1 : Math.max(1, Math.round((dur * fps) / 1000)),
    moving: !spec.still,
    files,
    frame,
    sound,
    ...(note ? { soundNote: note } : {})
  }
}

/** Default quality when a video has none set (the 7a bitrates / CRFs are about this). */
export const VIDEO_QUALITY = 62

/** MP4's bitrate for a quality (bits per pixel per frame, 0.02–0.2), in bits/s. */
export function mp4Bitrate(quality: number, w: number, h: number, fps: number): number {
  const bpp = 0.02 + (0.18 * quality) / 100
  return Math.round(Math.min(50e6, Math.max(200e3, bpp * w * h * Math.max(1, fps))))
}

/**
 * About how many bytes it makes (shown as "about"; a Preview's real size
 * replaces it in the panel). Calibrated on the app's own results with the
 * pinned ffmpeg (real-data checks of PR #20, 2026-11-23), mostly AI
 * illustrations: MP4 (h264_mf) 0.02-0.05 bits a pixel a frame (a photo
 * slideshow 0.12), VP9 about 0.04, PNG 0.06-0.27 bytes a pixel (a photo grid
 * 1.24: a Preview gives a better figure for photos), GIF 0.04-0.11 bytes a pixel
 * a frame, JPEG 0.03, AVIF 0.01. The old figures were up to 20x high.
 */
export function estimateBytes(p: Plan, o: RecipeOutput): number {
  const px = p.width * p.height
  const q = (o.quality ?? 80) / 100
  // A video holds every repeat (p.durationMs is all of them; p.frames is one
  // play); GIF, WebP and APNG loop by themselves, so their frames are stored once.
  const frames =
    OUTPUTS[o.format].media === 'video'
      ? Math.max(p.frames, Math.round((p.durationMs * p.fps) / 1000))
      : p.frames
  const all = px * frames
  let b: number
  switch (o.format) {
    case 'gif':
      b = all * 0.08 * Math.sqrt((o.colors ?? 256) / 256)
      break
    case 'webp':
      b = all * (o.lossless ? 0.3 : 0.01 + 0.08 * q)
      break
    case 'apng':
      b = all * 0.15
      break
    case 'mp4':
      // Windows' encoder stays well under its target on simple pictures.
      b =
        o.quality === undefined
          ? (all * 0.04) / 8
          : (mp4Bitrate(o.quality, p.width, p.height, p.fps) / 8) * (p.durationMs / 1000) * 0.5
      break
    case 'webm-vp9':
      b = all * (0.003 + 0.008 * ((o.quality ?? VIDEO_QUALITY) / 100))
      break
    case 'webm-av1':
      b = all * 0.6 * (0.003 + 0.008 * ((o.quality ?? VIDEO_QUALITY) / 100))
      break
    case 'png':
      b = px * 0.1
      break
    case 'jpeg':
      b = px * (0.01 + 0.06 * q)
      break
    case 'webp-still':
      b = px * (o.lossless ? 0.3 : 0.01 + 0.06 * q)
      break
    case 'avif':
      b = px * (0.003 + 0.015 * q)
      break
  }
  // A file's own headers (a video's container, a PNG's chunks).
  return Math.max(1000, Math.round(b * p.files + 2048 * p.files))
}

/**
 * "Fit under N MB": the next try after a result of `gotBytes`, or null when
 * there's nothing left to lower. GIF: fewer colours (to 64), then smaller;
 * lossy formats: lower quality (to 10), then smaller; PNG / APNG: smaller.
 */
export function nextTry(r: Recipe, plan: Plan, gotBytes: number): Recipe | null {
  const target = (r.output.maxMb ?? 0) * 1024 * 1024
  if (!target || gotBytes <= target) return null
  const share = target / gotBytes
  const o = { ...r.output }
  const spec = OUTPUTS[o.format]
  const shrink = (): Recipe | null => {
    const scale = r.steps.find((s) => s.op === 'scale')
    const cur = scale && scale.op === 'scale' ? scale.width : plan.frame.width
    const width = Math.floor(cur * Math.min(0.9, Math.sqrt(share) * 0.95))
    if (width < LIMITS.width.min || cur <= LIMITS.width.min) return null
    const steps: RecipeStep[] = r.steps.filter((s) => s.op !== 'scale')
    steps.push({ op: 'scale', width })
    return { ...r, steps, output: o }
  }
  if (o.format === 'gif') {
    const colors = o.colors ?? 256
    if (colors > 64) return { ...r, output: { ...o, colors: Math.max(64, colors >> 1) } }
    return shrink()
  }
  if (spec.quality && o.lossless) return { ...r, output: { ...o, lossless: false, quality: 80 } }
  if (spec.quality || spec.lossy) {
    const q = o.quality ?? (spec.lossy === 'optional' ? VIDEO_QUALITY : 80)
    if (q > 10)
      return {
        ...r,
        output: { ...o, quality: Math.max(10, Math.min(q - 5, Math.floor(q * share * 0.9))) }
      }
    return shrink()
  }
  return shrink()
}

/** Output size and length, in words ("about 2.4 MB · 3.2 s · 480 × 480 · 24 fps"). */
export function describePlan(p: Plan, bytes: number): string {
  const mb = bytes / (1024 * 1024)
  const size = mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
  const parts = [`about ${size}${p.files > 1 ? ` (${p.files} files)` : ''}`]
  if (p.moving) parts.push(`${(p.durationMs / 1000).toFixed(p.durationMs < 10_000 ? 2 : 1)} s`)
  parts.push(`${p.width} × ${p.height}`)
  if (p.moving) parts.push(`${Math.round(p.fps * 10) / 10} fps`)
  return parts.join(' · ')
}

const secs = (ms: number): string => `${Math.round(ms / 100) / 10} s`
const signed = (n: number): string => `${n > 0 ? '+' : ''}${n.toFixed(2)}`

/** One step in words ("rotate 90°"), or null when it changes nothing. */
function stepWords(s: RecipeStep): string | null {
  switch (s.op) {
    case 'trim':
      return `trim ${secs(s.startMs)}–${secs(s.endMs)}`
    case 'speed':
      return `speed ${s.factor}×`
    case 'reverse':
      return 'reverse'
    case 'boomerang':
      return 'boomerang'
    case 'fps':
      return `${s.fps} fps`
    case 'interpolate':
      return `smooth to ${s.fps} fps (${s.mode ?? 'blend'})`
    case 'crop':
      return `crop ${s.aspect}`
    case 'rotate':
      return `rotate ${s.deg}°`
    case 'flip':
      return s.h && s.v
        ? 'flip both ways'
        : s.h
          ? 'flip left ↔ right'
          : s.v
            ? 'flip upside down'
            : null
    case 'scale':
      return `width ${s.width} px`
    case 'letterbox':
      return `letterbox ${s.aspect}`
    case 'colorkey':
      return `${s.color} to transparent (tolerance ${s.similarity}%${s.blend ? `, soft edge ${s.blend}%` : ''})`
    case 'look': {
      const p: string[] = []
      if (s.grayscale) p.push('black and white')
      else if (s.saturation !== 1) p.push(`saturation ${s.saturation.toFixed(2)}`)
      if (s.brightness !== 0) p.push(`brightness ${signed(s.brightness)}`)
      if (s.contrast !== 1) p.push(`contrast ${s.contrast.toFixed(2)}`)
      if (s.sharpen > 0) p.push(`sharpen ${s.sharpen}`)
      if (s.blur > 0) p.push(`blur ${s.blur} px`)
      return p.length ? p.join(' · ') : null
    }
    case 'caption':
      return `caption “${s.text.length > 30 ? `${s.text.slice(0, 29)}…` : s.text}”`
    case 'watermark':
      return `watermark (${s.position.replace('-', ' ')})`
    case 'mute':
      return 'no sound'
    case 'volume':
      return `volume ${s.db > 0 ? '+' : ''}${s.db} dB`
    case 'audio': {
      const p = ['sound from an audio file']
      if (s.startMs) p.push(`from ${secs(s.startMs)}`)
      if (s.db) p.push(`${s.db > 0 ? '+' : ''}${s.db} dB`)
      if (s.fadeInMs) p.push(`fade in ${secs(s.fadeInMs)}`)
      if (s.fadeOutMs) p.push(`fade out ${secs(s.fadeOutMs)}`)
      return p.join(', ')
    }
    case 'fade':
      return (
        [s.inMs ? `fade in ${s.inMs} ms` : '', s.outMs ? `fade out ${s.outMs} ms` : '']
          .filter(Boolean)
          .join(' · ') || null
      )
  }
}

/**
 * Everything a checked recipe does, in words, nothing left out: what it
 * makes, then every step in the order it's done, then the output's settings
 * ("MP4 (H.264) · rotate 90° · crop 9:16"). A chat's convert_media card
 * shows it, so a step nobody asked for can't hide (real-data check of PR #20).
 */
export function describeRecipe(r: Recipe): string {
  const o = r.output
  const spec = OUTPUTS[o.format]
  const kind = kindOf(r)
  const parts: string[] = [spec.label]
  if (kind === 'frames')
    parts.push(
      `${r.inputs.length} stills, ${r.frameMs ?? 200} ms each${r.crossfadeMs ? `, ${r.crossfadeMs} ms cross-fades` : ''}`
    )
  if (kind === 'join') parts.push(`${r.inputs.length} clips joined`)
  if (kind === 'stack')
    parts.push(
      r.layout === 'grid'
        ? `${r.inputs.length} in a grid`
        : r.layout === 'column'
          ? `${r.inputs.length} one above the other`
          : `${r.inputs.length} side by side`
    )
  if (kind === 'svg' && r.svg)
    parts.push(
      `drawn ${r.svg.width} px wide${r.svg.durationMs ? `, ${secs(r.svg.durationMs)} at ${r.svg.fps} fps` : ''}`
    )
  for (const op of STEP_ORDER) {
    const s = r.steps.find((x) => x.op === op)
    const w = s ? stepWords(s) : null
    if (w) parts.push(w)
  }
  // Sound last (it isn't a picture step).
  for (const s of r.steps) {
    const w = AUDIO_OPS.includes(s.op) ? stepWords(s) : null
    if (w) parts.push(w)
  }
  if (o.pick?.mode === 'at') parts.push(`the frame at ${secs(o.pick.atMs)}`)
  if (o.pick?.mode === 'frames') parts.push(`${o.pick.count} frames`)
  if (o.pick?.mode === 'sheet') parts.push(`contact sheet ${o.pick.cols} × ${o.pick.rows}`)
  if (spec.loops) parts.push(o.plays === 0 ? 'loops forever' : `plays ${o.plays}×`)
  else if (spec.media === 'video' && o.plays > 1) parts.push(`repeats ${o.plays}×`)
  if (o.colors) parts.push(`${o.colors} colours`)
  if (o.dither) parts.push(`dither ${o.dither}`)
  if (o.quality !== undefined && (spec.quality || spec.lossy)) parts.push(`quality ${o.quality}`)
  if (o.lossless) parts.push('lossless')
  if (o.maxMb) parts.push(`under ${o.maxMb} MB`)
  return parts.join(' · ')
}

/** The ffmpeg filters a recipe needs beyond the basics (a build without one can't run it). */
export function filtersNeeded(r: Recipe): string[] {
  const out = new Set<string>()
  for (const s of r.steps) {
    // A caption is a picture the app draws, laid over the frames.
    if (s.op === 'caption') out.add('overlay')
    if (s.op === 'interpolate') out.add(s.mode === 'motion' ? 'minterpolate' : 'framerate')
    if (s.op === 'reverse' || s.op === 'boomerang') out.add('reverse')
    if (s.op === 'colorkey')
      for (const f of ['colorkey', 'blend', 'alphaextract', 'alphamerge']) out.add(f)
    if (s.op === 'watermark') {
      out.add('overlay')
      if (s.opacity < 1) out.add('colorchannelmixer')
    }
    if (s.op === 'look') {
      if (s.brightness !== 0 || s.contrast !== 1) out.add('lutrgb')
      if (s.grayscale || s.saturation !== 1) out.add('hue')
      if (s.sharpen > 0) out.add('unsharp')
      if (s.blur > 0) out.add('gblur')
    }
  }
  if (r.crossfadeMs) out.add('xfade')
  if (r.kind === 'stack')
    out.add(r.layout === 'column' ? 'vstack' : r.layout === 'grid' ? 'xstack' : 'hstack')
  if (r.output.pick?.mode === 'sheet') out.add('tile')
  return [...out]
}

/** A preview: at most this wide, this long and this many frames a second. */
export const PREVIEW = { width: 320, ms: 3000, fps: 12 } as const

/**
 * The quick, small version of a recipe shown before the full render: at most
 * 320 px wide, the first 3 s, 12 fps; the same format for images (so GIF
 * colours and JPEG quality show), animated WebP for videos, extracted frames
 * as one contact sheet; never "fit under". `limitMs`: cut the result there.
 */
export function previewRecipe(r: Recipe, plan: Plan): { recipe: Recipe; limitMs: number } {
  const spec = OUTPUTS[r.output.format]
  const o = r.output
  const output: RecipeOutput =
    spec.media === 'video'
      ? { format: 'webp', plays: 0, quality: 70, lossless: false }
      : { ...o, ...(o.pick?.mode === 'frames' ? { pick: sheetOf(o.pick.count) } : {}) }
  delete output.maxMb
  // A preview has no sound (a video's is an animated WebP).
  const steps: RecipeStep[] = r.steps
    .filter((s) => !AUDIO_OPS.includes(s.op))
    .map((s) => {
      if (s.op === 'fps') return { ...s, fps: Math.min(s.fps, PREVIEW.fps) }
      if (s.op === 'interpolate') return { ...s, fps: Math.min(s.fps, PREVIEW.fps) }
      return s
    })
  const scale = steps.findIndex((s) => s.op === 'scale')
  const width = Math.min(
    scale >= 0 ? (steps[scale] as { width: number }).width : plan.frame.width,
    PREVIEW.width
  )
  if (r.kind !== 'svg') {
    if (scale >= 0) steps[scale] = { op: 'scale', width }
    else if (plan.frame.width > PREVIEW.width) steps.push({ op: 'scale', width })
  }
  const moving = plan.frame.durationMs > 0
  if (moving && plan.fps > PREVIEW.fps && !setFps(steps) && r.kind !== 'svg')
    steps.push({ op: 'fps', fps: PREVIEW.fps })
  return {
    recipe: {
      ...r,
      ...(r.svg
        ? {
            svg: {
              width: Math.min(r.svg.width, PREVIEW.width),
              durationMs: Math.min(r.svg.durationMs, PREVIEW.ms),
              fps: Math.min(r.svg.fps, PREVIEW.fps)
            }
          }
        : {}),
      steps,
      output
    },
    limitMs: moving && !spec.still ? PREVIEW.ms : 0
  }
}

const sheetOf = (count: number): StillPick => {
  const cols = Math.min(LIMITS.sheetCols.max, Math.ceil(Math.sqrt(count)))
  return { mode: 'sheet', cols, rows: Math.min(LIMITS.sheetRows.max, Math.ceil(count / cols)) }
}
