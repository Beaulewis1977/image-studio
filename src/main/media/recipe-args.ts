// A checked recipe (shared/recipe.ts) → ffmpeg's argument list (Phase 7).
// Every argument is fixed here or a number from the checked recipe; file
// paths are only ever the app's own (each input after its own
// `-protocol_whitelist file,pipe` and `-i`, the output last after `-n`),
// never inside the filter graph. Phase 7b adds the toolkit's operations as
// entries in STEP_FILTERS (in STEP_ORDER) and outputs as outputArgs cases;
// a caption's text and font are files in the job's folder (relative names,
// ffmpeg runs there), never part of the graph.

import {
  AUDIO_ENCODER,
  audioNeedOf,
  FONTS,
  kindOf,
  OUTPUTS,
  setFps,
  type Position,
  type Recipe,
  type RecipeStep,
  type StepOp
} from '@shared/recipe'
import { mp4Bitrate, planOf, sheetCell, STEP_ORDER, type Plan } from '@shared/recipe-plan'
import type { CaptionJob } from './svg-tiles'

/** What the app knows about each input (from its asset record and its bytes). */
export interface InputFile {
  path: string
  /** ffmpeg's demuxer for it, from its bytes (sniffInput): always given with -f. */
  demuxer: Demuxer
  width: number
  height: number
  /** Animations and videos: one play, in ms. */
  durationMs?: number
  /** It moves (default: yes, except frames). */
  moving?: boolean
  fps?: number
  /** A video with a sound track (its record, read with ffmpeg; Phase 9b). */
  audio?: boolean
}

export interface BuildContext {
  inputs: InputFile[]
  /** A new file in the app's own working folder (it doesn't exist yet). */
  outPath: string
  /** Which AV1 encoder the build has. */
  av1Encoder?: 'libsvtav1' | 'libaom-av1'
  /** The watermark step's image (a still of the app's own). */
  watermark?: InputFile
  /** The caption step's picture: a PNG the app drew in the job's folder (captionJob). */
  caption?: InputFile
  /** A preview: the output stops here (ms), so ffmpeg reads no more than it needs. */
  limitMs?: number
  /** The audio step's file (an audio upload of the app's own), read as what its bytes are. */
  audioTrack?: { path: string; demuxer: Demuxer }
}

/**
 * A caption: a transparent PNG the app draws (wrapped and fitted to the
 * frame, emoji included) and writes in the job's own folder; ffmpeg only lays
 * it over the frames. The text never reaches ffmpeg (real-data check of
 * PR #20: drawtext ran long captions off the edges and drew emoji as boxes).
 */
export const CAPTION_IMAGE = 'caption.png'

export interface Built {
  args: string[]
  /** How long the output is (for progress). */
  expectedMs: number
  plan: Plan
}

/**
 * The demuxers an input may be read with: one per format the app converts,
 * picked from the file's own bytes, never left to ffmpeg's probing (a file
 * named .png that's really a playlist or a concat list would otherwise make
 * ffmpeg open other files).
 */
export type Demuxer =
  | 'gif'
  | 'apng'
  | 'png_pipe'
  | 'jpeg_pipe'
  | 'webp_anim'
  | 'webp_pipe'
  | 'mov'
  | 'matroska'
  /** An SVG's frames, rendered by the app into the job's folder (never from a file's bytes). */
  | 'image2'
  /** Audio files you added (Phase 9b; M4A is mov). */
  | 'mp3'
  | 'wav'
  | 'aac'
  | 'ogg'
  | 'flac'

/** An input's file read as what its bytes are. */
export interface SniffedInput {
  demuxer: Demuxer
  /** It moves (an animation or a video), or it's a still. */
  moving: boolean
}

/**
 * What a file is, from its first bytes (64 KB is plenty: a PNG's acTL
 * comes before its image data), or null when it's none of the formats a
 * conversion takes. Checked with the pinned ffmpeg (2026-11-22): a still
 * WebP needs webp_pipe and an animated one webp_anim; an APNG apng.
 */
export function sniffInput(b: Uint8Array): SniffedInput | null {
  const s = (from: number, to: number): string =>
    Buffer.from(b.subarray(from, to)).toString('latin1')
  if (/^GIF8[79]a$/.test(s(0, 6))) return { demuxer: 'gif', moving: gifFrames(b) > 1 }
  if (
    b[0] === 0x89 &&
    s(1, 4) === 'PNG' &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  ) {
    // Chunks until the image data: an acTL makes it an APNG.
    let at = 8
    while (at + 8 <= b.length) {
      const len = ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
      const type = s(at + 4, at + 8)
      if (type === 'acTL') return { demuxer: 'apng', moving: true }
      if (type === 'IDAT' || type === 'IEND') break
      at += 12 + len
    }
    return { demuxer: 'png_pipe', moving: false }
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return { demuxer: 'jpeg_pipe', moving: false }
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') {
    // VP8X with the animation flag: animated.
    const animated = s(12, 16) === 'VP8X' && (b[20] & 0x02) !== 0
    return animated
      ? { demuxer: 'webp_anim', moving: true }
      : { demuxer: 'webp_pipe', moving: false }
  }
  if (s(4, 8) === 'ftyp') return { demuxer: 'mov', moving: true }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3)
    return { demuxer: 'matroska', moving: true }
  return null
}

/** Frames in a GIF's first bytes (2 is enough to say it moves). */
function gifFrames(b: Uint8Array): number {
  // Walk the blocks (never a byte search: image data can hold any bytes):
  // the header and screen descriptor, its colour table, then extensions and
  // images until the end or the bytes read run out.
  const skipSubBlocks = (at: number): number => {
    while (at < b.length && b[at] !== 0) at += b[at] + 1
    return at + 1
  }
  let at = 13 + (b[10] & 0x80 ? 3 * (1 << ((b[10] & 0x07) + 1)) : 0)
  let n = 0
  while (at < b.length && n < 2) {
    const block = b[at]
    if (block === 0x2c) {
      n++
      const flags = b[at + 9]
      at += 10 + (flags & 0x80 ? 3 * (1 << ((flags & 0x07) + 1)) : 0)
      at = skipSubBlocks(at + 1) // the LZW code size, then the image data
    } else if (block === 0x21) at = skipSubBlocks(at + 2)
    else break // 0x3b (the end), or not a GIF block
  }
  return n
}

const BASE = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1']
const INPUT = ['-protocol_whitelist', 'file,pipe']

const sec = (ms: number): string => (ms / 1000).toFixed(3)
const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)
/** A number for a filter option (at most 3 decimals, no exponent). */
const n3 = (n: number): string => String(Math.round(n * 1000) / 1000)

/**
 * The filter graph, built as one stream (`cur`) with filters added to it;
 * a step that needs a second stream (boomerang, overlays) closes the chain
 * into a label first. Labels are the app's own ([s1], [s2]…).
 */
class Graph {
  readonly parts: string[] = []
  chain: string[] = []
  private n = 0
  constructor(public cur: string) {}
  label(): string {
    return `[s${++this.n}]`
  }
  add(...f: string[]): void {
    this.chain.push(...f)
  }
  /** Close the chain into a new label (now the stream). */
  flush(): string {
    if (!this.chain.length) return this.cur
    const l = this.label()
    this.parts.push(`${this.cur}${this.chain.join(',')}${l}`)
    this.chain = []
    this.cur = l
    return l
  }
}

/** What a step sees: the plan (sizes, lengths) and the output's kind. */
interface StepCtx {
  g: Graph
  video: boolean
  plan: Plan
  /** The watermark's input index. */
  wm?: number
  /** The caption picture's input index. */
  cap?: number
}

/** A margin from the edges: 4 % of the shorter side. */
const margin = (p: Plan): number =>
  Math.max(2, Math.round(0.04 * Math.min(p.frame.width, p.frame.height)))

/** What the app draws for a caption step: fitted to the frame it goes on, inside its margin. */
export function captionJob(s: Extract<RecipeStep, { op: 'caption' }>, plan: Plan): CaptionJob {
  const font = FONTS[s.font] ?? FONTS.segoe
  return {
    text: s.text,
    family: font.family,
    weight: font.weight,
    color: s.color,
    align: s.position.endsWith('left') ? 'left' : s.position.endsWith('right') ? 'right' : 'center',
    box: s.box,
    sizePx: Math.max(8, Math.round((plan.frame.height * s.sizePct) / 100)),
    frameWidth: plan.frame.width,
    frameHeight: plan.frame.height,
    margin: margin(plan)
  }
}

/** x and y for a position (W/H: the picture; w/h: what's placed; m: margin). */
function place(
  pos: Position,
  m: number,
  v: { W: string; H: string; w: string; h: string }
): { x: string; y: string } {
  const [row, col] = pos.includes('-')
    ? (pos.split('-') as [string, string])
    : pos === 'top' || pos === 'bottom'
      ? [pos, 'center']
      : pos === 'center'
        ? ['center', 'center']
        : ['center', pos]
  const x = col === 'left' ? `${m}` : col === 'right' ? `${v.W}-${v.w}-${m}` : `(${v.W}-${v.w})/2`
  const y = row === 'top' ? `${m}` : row === 'bottom' ? `${v.H}-${v.h}-${m}` : `(${v.H}-${v.h})/2`
  return { x, y }
}

/** One operation's filters, in STEP_ORDER. */
const STEP_FILTERS: Partial<{
  [K in RecipeStep['op']]: (s: Extract<RecipeStep, { op: K }>, c: StepCtx) => void
}> = {
  trim: (s, c) =>
    c.g.add(`trim=start=${sec(s.startMs)}:end=${sec(s.endMs)}`, 'setpts=PTS-STARTPTS'),
  speed: (s, c) => c.g.add(`setpts=PTS/${n3(s.factor)}`),
  reverse: (_s, c) => c.g.add('reverse'),
  boomerang: (_s, c) => {
    const from = c.g.flush()
    const [f, b, r, out] = [c.g.label(), c.g.label(), c.g.label(), c.g.label()]
    c.g.parts.push(`${from}split${f}${b}`, `${b}reverse${r}`, `${f}${r}concat=n=2:v=1:a=0${out}`)
    c.g.cur = out
  },
  fps: (s, c) => c.g.add(`fps=${s.fps}`),
  // The last frame is held for its own length first (clones, 1 s: minterpolate
  // needs frames after the last one to finish it), then the in-between frames,
  // one fixed rate (framerate's last frame keeps its source's length), and the
  // stream cut at the planned end. Without the padding a 3-frame, 600 ms GIF
  // came out 5 frames / 250 ms (motion) or 750 ms (blend) with the pinned
  // ffmpeg (real-data check of PR #20); steps after this one keep the length.
  interpolate: (s, c) =>
    c.g.add(
      'tpad=stop_mode=clone:stop_duration=1',
      s.mode === 'motion' ? `minterpolate=fps=${s.fps}:mi_mode=mci` : `framerate=fps=${s.fps}`,
      `fps=${s.fps}`,
      `trim=end=${sec(c.plan.frame.durationMs)}`
    ),
  // The largest centred part of that shape (ffmpeg works the size out).
  crop: (s, c) => {
    const [a, b] = s.aspect.split(':')
    c.g.add(`crop=w='min(iw,ih*${a}/${b})':h='min(ih,iw*${b}/${a})'`)
  },
  rotate: (s, c) =>
    c.g.add(
      ...(s.deg === 90
        ? ['transpose=clock']
        : s.deg === 270
          ? ['transpose=cclock']
          : ['hflip', 'vflip'])
    ),
  flip: (s, c) => c.g.add(...(s.h ? ['hflip'] : []), ...(s.v ? ['vflip'] : [])),
  // Height follows (even for video encoders); Lanczos for quality.
  scale: (s, c) =>
    c.g.add(`scale=${c.video ? even(s.width) : s.width}:${c.video ? -2 : -1}:flags=lanczos`),
  // Colour to transparent (Phase 14c): fixed text, a checked colour and two
  // whole percentages turned into ffmpeg's 0.01–1 and 0–1. colorkey rebuilds
  // alpha from the colour alone, so the alpha kept is the lower of the
  // original's and the key's (blend's darken), merged back onto the colours.
  colorkey: (s, c) => {
    c.g.add('format=rgba')
    const from = c.g.flush()
    const [rgb, orig, key, a1, a2, alpha, out] = Array.from({ length: 7 }, () => c.g.label())
    c.g.parts.push(
      `${from}split=3${rgb}${orig}${key}`,
      `${orig}alphaextract${a1}`,
      `${key}colorkey=color=0x${s.color.slice(1)}:similarity=${(s.similarity / 100).toFixed(2)}:blend=${(s.blend / 100).toFixed(2)},alphaextract${a2}`,
      `${a1}${a2}blend=all_mode=darken${alpha}`,
      `${rgb}${alpha}alphamerge${out}`
    )
    c.g.cur = out
  },
  letterbox: (s, c) => {
    const [a, b] = s.aspect.split(':')
    c.g.add(
      'format=rgba',
      `pad=w='max(iw,ceil(ih*${a}/${b}))':h='max(ih,ceil(iw*${b}/${a}))':x='(ow-iw)/2':y='(oh-ih)/2':color=0x${s.color.slice(1)}`
    )
  },
  // The LGPL build has no eq (it's GPL-only): brightness and contrast are a
  // lookup table per colour (alpha kept), saturation and grey are hue's.
  look: (s, c) => {
    if (s.brightness !== 0 || s.contrast !== 1) {
      const e = `'clip((val-128)*${n3(s.contrast)}+128+${Math.round(s.brightness * 255)},0,255)'`
      c.g.add(`lutrgb=r=${e}:g=${e}:b=${e}`)
    }
    if (s.grayscale || s.saturation !== 1) c.g.add(`hue=s=${s.grayscale ? 0 : n3(s.saturation)}`)
    if (s.sharpen > 0) c.g.add(`unsharp=5:5:${n3(s.sharpen)}`)
    if (s.blur > 0) c.g.add(`gblur=sigma=${n3(s.blur)}`)
  },
  // The app's own picture of the caption (already its final size), placed
  // inside the margin; it stays over every frame.
  caption: (s, c) => {
    if (c.cap === undefined) throw new Error('The caption’s picture is missing.')
    const from = c.g.flush()
    const pic = c.g.label()
    const out = c.g.label()
    c.g.parts.push(`[${c.cap}:v]format=rgba${pic}`)
    const { x, y } = place(s.position, margin(c.plan), { W: 'W', H: 'H', w: 'w', h: 'h' })
    c.g.parts.push(`${from}${pic}overlay=x=${x}:y=${y}:format=auto${out}`)
    c.g.cur = out
  },
  watermark: (s, c) => {
    if (c.wm === undefined) throw new Error('The watermark’s image is missing.')
    const from = c.g.flush()
    const mark = c.g.label()
    const out = c.g.label()
    const px = Math.max(2, Math.round((c.plan.frame.width * s.widthPct) / 100))
    const alpha = s.opacity < 1 ? `,colorchannelmixer=aa=${n3(s.opacity)}` : ''
    c.g.parts.push(`[${c.wm}:v]scale=${px}:-1:flags=lanczos,format=rgba${alpha}${mark}`)
    const { x, y } = place(s.position, margin(c.plan), { W: 'W', H: 'H', w: 'w', h: 'h' })
    c.g.parts.push(`${from}${mark}overlay=x=${x}:y=${y}:format=auto${out}`)
    c.g.cur = out
  },
  fade: (s, c) => {
    const d = c.plan.frame.durationMs
    if (s.inMs) c.g.add(`fade=t=in:st=0:d=${sec(Math.min(s.inMs, d))}`)
    if (s.outMs) {
      const out = Math.min(s.outMs, d)
      c.g.add(`fade=t=out:st=${sec(d - out)}:d=${sec(out)}`)
    }
  }
}

function addSteps(steps: RecipeStep[], c: StepCtx, skip: readonly StepOp[] = []): void {
  for (const op of STEP_ORDER) {
    if (skip.includes(op)) continue
    const s = steps.find((x) => x.op === op)
    const f = STEP_FILTERS[op] as ((x: RecipeStep, c: StepCtx) => void) | undefined
    if (s && f) f(s, c)
  }
}

/** GIF's loop field: 0 forever, -1 once, n: n more times. */
function gifLoop(plays: number): string {
  if (plays === 0) return '0'
  return plays === 1 ? '-1' : String(plays - 1)
}

/** A video's sound: its encoder (MP4: ffmpeg's own AAC; WebM: Opus), or none. */
function soundArgs(r: Recipe, plan: Plan): string[] {
  const need = audioNeedOf(r.output.format)
  if (!need || plan.sound === 'none') return ['-an']
  return ['-c:a', AUDIO_ENCODER[need], '-b:a', need === 'aac' ? '160k' : '128k']
}

/**
 * The sound's filters into [aout] (null: no sound). The clip's own: its trim
 * and fade, its volume; an audio track: from its start, at its volume, faded.
 * Either is padded with silence and cut to the video's length exactly.
 */
function soundGraph(r: Recipe, plan: Plan, trackInput: number | undefined): string | null {
  if (plan.sound === 'none') return null
  const end = sec(plan.durationMs)
  const f: string[] = []
  let from: string
  if (plan.sound === 'track') {
    const s = r.steps.find((x) => x.op === 'audio')
    if (s?.op !== 'audio' || trackInput === undefined)
      throw new Error('The audio track’s file is missing.')
    from = `[${trackInput}:a]`
    f.push(`atrim=start=${sec(s.startMs)}`, 'asetpts=PTS-STARTPTS')
    if (s.db) f.push(`volume=${s.db}dB`)
    f.push('apad', `atrim=end=${end}`)
    if (s.fadeInMs) f.push(`afade=t=in:st=0:d=${sec(Math.min(s.fadeInMs, plan.durationMs))}`)
    if (s.fadeOutMs) {
      const out = Math.min(s.fadeOutMs, plan.durationMs)
      f.push(`afade=t=out:st=${sec(plan.durationMs - out)}:d=${sec(out)}`)
    }
  } else {
    from = '[0:a]'
    const trim = r.steps.find((x) => x.op === 'trim')
    // The picture's trim moves its start to 0; the sound moves by exactly the
    // same amount (never to its own first sample: sound that starts after the
    // first frame would come early).
    if (trim?.op === 'trim')
      f.push(
        `atrim=start=${sec(trim.startMs)}:end=${sec(trim.endMs)}`,
        `asetpts=PTS-${sec(trim.startMs)}/TB`
      )
    const vol = r.steps.find((x) => x.op === 'volume')
    if (vol?.op === 'volume') f.push(`volume=${vol.db}dB`)
    f.push('apad', `atrim=end=${end}`)
    const fade = r.steps.find((x) => x.op === 'fade')
    if (fade?.op === 'fade') {
      const d = plan.durationMs
      if (fade.inMs) f.push(`afade=t=in:st=0:d=${sec(Math.min(fade.inMs, d))}`)
      if (fade.outMs) {
        const out = Math.min(fade.outMs, d)
        f.push(`afade=t=out:st=${sec(d - out)}:d=${sec(out)}`)
      }
    }
  }
  return `${from}${f.join(',')}[aout]`
}

/** The output's encoder arguments. */
function outputArgs(r: Recipe, ctx: BuildContext, plan: Plan): string[] {
  const o = r.output
  switch (o.format) {
    case 'gif':
      return ['-loop', gifLoop(o.plays)]
    case 'webp':
      return [
        '-c:v',
        'libwebp_anim',
        '-lossless',
        o.lossless ? '1' : '0',
        '-q:v',
        String(o.quality ?? 80),
        ...(o.compression !== undefined ? ['-compression_level', String(o.compression)] : []),
        // WebP's loop count: 0 forever, else plays in all.
        '-loop',
        String(o.plays),
        '-an'
      ]
    case 'mp4':
      // Windows' own H.264 encoder (Media Foundation): no GPL code.
      return [
        '-c:v',
        'h264_mf',
        '-b:v',
        o.quality === undefined
          ? '8M'
          : String(mp4Bitrate(o.quality, plan.width, plan.height, plan.fps)),
        '-movflags',
        '+faststart',
        ...soundArgs(r, plan)
      ]
    case 'webm-vp9':
      return [
        '-c:v',
        'libvpx-vp9',
        '-b:v',
        '0',
        '-crf',
        o.quality === undefined ? '32' : String(Math.round(63 - (o.quality * 50) / 100)),
        '-row-mt',
        '1',
        ...soundArgs(r, plan)
      ]
    case 'webm-av1': {
      const crf = o.quality === undefined ? '35' : String(Math.round(63 - (o.quality * 55) / 100))
      return ctx.av1Encoder === 'libaom-av1'
        ? ['-c:v', 'libaom-av1', '-crf', crf, '-b:v', '0', '-cpu-used', '6', ...soundArgs(r, plan)]
        : ['-c:v', 'libsvtav1', '-crf', crf, '-preset', '8', ...soundArgs(r, plan)]
    }
    case 'apng':
      return ['-c:v', 'apng', ...pngLevel(o.compression), '-plays', String(o.plays), '-f', 'apng']
    case 'png':
      return ['-c:v', 'png', ...pngLevel(o.compression), ...stills(plan)]
    case 'jpeg':
      // ffmpeg's JPEG quality: 2 (best) – 31.
      return [
        '-c:v',
        'mjpeg',
        '-q:v',
        String(Math.min(31, Math.max(2, Math.round(31 - (o.quality ?? 85) * 0.29)))),
        ...stills(plan)
      ]
    case 'webp-still':
      return [
        '-c:v',
        'libwebp',
        '-lossless',
        o.lossless ? '1' : '0',
        '-q:v',
        String(o.quality ?? 80),
        ...(o.compression !== undefined ? ['-compression_level', String(o.compression)] : []),
        ...stills(plan)
      ]
    case 'avif': {
      const crf = String(Math.round(63 - ((o.quality ?? 60) * 55) / 100))
      return [
        ...(ctx.av1Encoder === 'libaom-av1'
          ? [
              '-c:v',
              'libaom-av1',
              '-still-picture',
              '1',
              '-crf',
              crf,
              '-b:v',
              '0',
              '-cpu-used',
              '6'
            ]
          : ['-c:v', 'libsvtav1', '-crf', crf, '-preset', '8']),
        '-frames:v',
        '1',
        '-f',
        'avif'
      ]
    }
  }
}

/** PNG's zlib level (0–9) from the recipe's compression (0–6). */
const pngLevel = (c: number | undefined): string[] =>
  c === undefined ? [] : ['-compression_level', String(Math.round(c * 1.5))]

/** Still files: one (always that file), or extracted frames (a numbered pattern). */
const stills = (plan: Plan): string[] => [
  '-frames:v',
  String(plan.files),
  ...(plan.files === 1 ? ['-update', '1'] : []),
  '-f',
  'image2'
]

/** The name pattern for extracted frames (in the job's own folder). */
export const FRAME_PATTERN = 'frame_%03d'

export function buildArgs(r: Recipe, ctx: BuildContext): Built {
  const spec = OUTPUTS[r.output.format]
  const video = spec.media === 'video'
  const kind = kindOf(r)
  if (!ctx.inputs.length || ctx.inputs.length !== r.inputs.length)
    throw new Error('The inputs don’t match the recipe.')
  const plan = planOf(
    r,
    ctx.inputs.map((f) => ({
      width: f.width,
      height: f.height,
      moving: f.moving ?? kind !== 'frames',
      ...(f.durationMs ? { durationMs: f.durationMs } : {}),
      ...(f.fps ? { fps: f.fps } : {}),
      ...(f.audio ? { audio: true } : {})
    }))
  )
  const args = [...BASE]
  const fpsStep = setFps(r.steps)
  /** Output frame rate for GIF / WebP made from stills (`-r`). */
  let outRate: string | null = null
  let g: Graph
  const parts: string[] = []
  // The caption's picture, then the watermark, are read last (after the recipe's own inputs).
  const hasCaption = r.steps.some((s) => s.op === 'caption')
  if (hasCaption !== !!ctx.caption)
    throw new Error(
      hasCaption ? 'The caption’s picture is missing.' : 'A caption picture without a caption step.'
    )
  const cap = ctx.caption ? ctx.inputs.length : undefined
  const wm = ctx.watermark ? ctx.inputs.length + (ctx.caption ? 1 : 0) : undefined
  if (kind === 'convert' || kind === 'svg') {
    const f = ctx.inputs[0]
    // An SVG's frames: the app's own numbered PNGs, at the rate they were drawn.
    if (f.demuxer === 'image2')
      args.push(...INPUT, '-framerate', String(f.fps ?? 24), '-f', 'image2', '-i', f.path)
    else args.push(...INPUT, '-f', f.demuxer, '-i', f.path)
    g = new Graph('[0:v]')
    // The steps; a video gets a fixed rate before it's repeated.
    addSteps(r.steps, { g, video, plan, wm, cap })
    if (video && !fpsStep && kind === 'convert') g.add('fps=30')
  } else if (kind === 'frames' && r.crossfadeMs) {
    // A slideshow: each still held for its length, cross-faded into the next
    // (at a fixed rate: xfade needs one).
    const frameMs = r.frameMs ?? 200
    const cf = r.crossfadeMs
    const first = ctx.inputs[0]
    const scale = r.steps.find((s) => s.op === 'scale')
    const w = even(scale ? scale.width : first.width)
    const h = even(scale ? (first.height * scale.width) / first.width : first.height)
    const fps = String(fpsStep ?? 30)
    ctx.inputs.forEach((f, i) => {
      args.push(...INPUT, '-f', f.demuxer, '-i', f.path)
      parts.push(
        `[${i}:v]trim=end_frame=1,scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,format=rgba,loop=loop=-1:size=1,fps=${fps},trim=duration=${sec(frameMs)},setpts=PTS-STARTPTS[${i ? `f${i}` : 'x0'}]`
      )
    })
    for (let i = 1; i < ctx.inputs.length; i++)
      parts.push(
        `[x${i - 1}][f${i}]xfade=transition=fade:duration=${sec(cf)}:offset=${sec(i * (frameMs - cf))}[x${i}]`
      )
    g = new Graph(`[x${ctx.inputs.length - 1}]`)
    g.parts.push(...parts)
    if (!video) outRate = fps
    addSteps(r.steps, { g, video, plan, wm, cap }, ['scale', 'fps', 'interpolate'])
  } else if (kind === 'join' || kind === 'stack') {
    // Each input to the first's size (join and grid: letterboxed; side by
    // side: the first's height or width), at one rate when they move; then
    // joined end to end, or stacked (ending with the shortest).
    const first = ctx.inputs[0]
    const moving = plan.frame.durationMs > 0
    const fps = String(fpsStep ?? (video ? 30 : 20))
    const W = even(first.width)
    const H = even(first.height)
    const layout = r.layout ?? 'row'
    ctx.inputs.forEach((f, i) => {
      args.push(...INPUT, '-f', f.demuxer, '-i', f.path)
      const size =
        kind === 'join' || layout === 'grid'
          ? `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black@0`
          : layout === 'row'
            ? `scale=-2:${H}:flags=lanczos`
            : `scale=${W}:-2:flags=lanczos`
      const rate = moving ? `fps=${fps},` : ''
      parts.push(`[${i}:v]${rate}${size},setsar=1,format=rgba[t${i}]`)
    })
    const ins = ctx.inputs.map((_, i) => `[t${i}]`).join('')
    const n = ctx.inputs.length
    const grid = ['0_0', 'w0_0', '0_h0', 'w0_h0'].slice(0, n).join('|')
    parts.push(
      kind === 'join'
        ? `${ins}concat=n=${n}:v=1:a=0[c]`
        : layout === 'row'
          ? `${ins}hstack=inputs=${n}:shortest=1[c]`
          : layout === 'column'
            ? `${ins}vstack=inputs=${n}:shortest=1[c]`
            : `${ins}xstack=inputs=${n}:layout=${grid}:fill=black@0:shortest=1[c]`
    )
    g = new Graph('[c]')
    g.parts.push(...parts)
    if (moving && !video) outRate = fps
    addSteps(r.steps, { g, video, plan, wm, cap }, ['fps'])
  } else if (kind === 'frames') {
    // Frames from stills: one frame from each (all at the first one's size,
    // letterboxed), joined in order, then timed exactly: frame N at
    // N × frameMs (checked with a real ffmpeg: concat alone mistimes them and
    // a frame-rate change drops some).
    const frameMs = r.frameMs ?? 200
    const first = ctx.inputs[0]
    const scale = r.steps.find((s) => s.op === 'scale')
    const w = even(scale ? scale.width : first.width)
    const h = even(scale ? (first.height * scale.width) / first.width : first.height)
    const rate = `1000/${frameMs}`
    ctx.inputs.forEach((f, i) => {
      // No demuxer options: a still may be a PNG, a JPEG, a WebP or a
      // one-frame GIF (whose demuxer has no -framerate); timing is set below.
      args.push(...INPUT, '-f', f.demuxer, '-i', f.path)
      parts.push(
        `[${i}:v]trim=end_frame=1,scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,format=rgba[f${i}]`
      )
    })
    const expectedMs = frameMs * ctx.inputs.length
    parts.push(
      `${ctx.inputs.map((_, i) => `[f${i}]`).join('')}concat=n=${ctx.inputs.length}:v=1:a=0[c]`
    )
    g = new Graph('[c]')
    g.parts.push(...parts)
    g.add('settb=1/1000', `setpts=N*${frameMs}`)
    // Always to a fixed rate (the picked one; videos 30; else one frame per
    // still), with the last frame kept its full length and the stream cut at
    // the exact end: the output's own rate conversion otherwise adds or drops
    // a frame (20 ms frames once came out as 4 frames / 80 ms).
    const fps = fpsStep ? String(fpsStep) : video ? '30' : rate
    g.add(
      `tpad=stop_mode=clone:stop_duration=${sec(frameMs)}`,
      `fps=${fps}`,
      `trim=end=${sec(expectedMs)}`
    )
    if (!video) outRate = fps
    // The other steps (size and rate are set above).
    addSteps(r.steps, { g, video, plan, wm, cap }, ['scale', 'fps', 'interpolate'])
  } else throw new Error('That kind of conversion isn’t built yet.')
  // A still from something that moves: which frame(s).
  const pick = spec.still && plan.frame.durationMs > 0 ? r.output.pick : undefined
  if (pick?.mode === 'at' && pick.atMs > 0)
    g.add(`trim=start=${sec(pick.atMs)}`, 'setpts=PTS-STARTPTS')
  if (pick?.mode === 'frames') g.add(`fps=${pick.count * 1000}/${plan.frame.durationMs}`)
  if (pick?.mode === 'sheet') {
    const cells = pick.cols * pick.rows
    g.add(
      `fps=${cells * 1000}/${plan.frame.durationMs}`,
      `scale=${sheetCell(plan.frame.width, pick.cols)}:-1:flags=lanczos`,
      `tile=${pick.cols}x${pick.rows}`
    )
  }
  // AVIF: 4:2:0, so even sizes.
  if (r.output.format === 'avif') g.add('scale=trunc(iw/2)*2:trunc(ih/2)*2', 'format=yuv420p')
  if (video) {
    // A video repeats the clip in the file (it can't loop by itself): after
    // the trim and the fixed frame rate, so the trimmed clip repeats.
    if (r.output.plays > 1) g.add(`loop=loop=${r.output.plays - 1}:size=32767:start=0`)
    g.add('scale=trunc(iw/2)*2:trunc(ih/2)*2', 'format=yuv420p')
  }
  const body = g.chain.length ? g.chain.join(',') : 'null'
  const o = r.output
  const dither = o.dither ?? 'bayer'
  const tail =
    o.format === 'gif'
      ? `${body},split[a][b];[a]palettegen=stats_mode=diff${o.colors ? `:max_colors=${o.colors}` : ''}[p];[b][p]paletteuse=dither=${dither}${dither === 'bayer' ? ':bayer_scale=3' : ''}[out]`
      : `${body}[out]`
  if (ctx.caption) args.push(...INPUT, '-f', ctx.caption.demuxer, '-i', ctx.caption.path)
  if (ctx.watermark) {
    if (!r.steps.some((s) => s.op === 'watermark'))
      throw new Error('A watermark image without a watermark step.')
    args.push(...INPUT, '-f', ctx.watermark.demuxer, '-i', ctx.watermark.path)
  }
  // The audio track's file is read last (after the caption and the watermark).
  const hasTrack = plan.sound === 'track'
  if (hasTrack !== !!ctx.audioTrack)
    throw new Error(
      hasTrack ? 'The audio track’s file is missing.' : 'An audio file without an audio step.'
    )
  const track = ctx.audioTrack
    ? ctx.inputs.length + (ctx.caption ? 1 : 0) + (ctx.watermark ? 1 : 0)
    : undefined
  if (ctx.audioTrack) args.push(...INPUT, '-f', ctx.audioTrack.demuxer, '-i', ctx.audioTrack.path)
  const audio = soundGraph(r, plan, track)
  const graph = [...g.parts, `${g.cur}${tail}`, ...(audio ? [audio] : [])].join(';')
  args.push(
    '-filter_complex',
    graph,
    '-map',
    '[out]',
    ...(audio ? ['-map', '[aout]'] : []),
    ...(outRate ? ['-r', outRate] : []),
    ...outputArgs(r, ctx, plan),
    ...(ctx.limitMs ? ['-t', sec(ctx.limitMs)] : []),
    '-n',
    ctx.outPath
  )
  return { args, expectedMs: Math.max(1, plan.durationMs || plan.frame.durationMs || 1000), plan }
}

/** Does the file start like this format? (What ffmpeg wrote is checked before it's kept.) */
export function looksLike(format: Recipe['output']['format'], b: Uint8Array): boolean {
  const s = (from: number, to: number): string =>
    Buffer.from(b.subarray(from, to)).toString('latin1')
  switch (format) {
    case 'gif':
      return /^GIF8[79]a$/.test(s(0, 6))
    case 'webp':
      return s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP'
    case 'mp4':
      return s(4, 8) === 'ftyp'
    case 'webm-vp9':
    case 'webm-av1':
      return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3
    case 'apng':
      return sniffInput(b)?.demuxer === 'apng'
    case 'png':
      return sniffInput(b)?.demuxer === 'png_pipe'
    case 'jpeg':
      return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
    case 'webp-still':
      return sniffInput(b)?.demuxer === 'webp_pipe'
    case 'avif':
      return s(4, 8) === 'ftyp' && /avi[fs]/.test(s(8, 40))
  }
}

/** The first frame of a video the app just made, as a PNG poster (its gallery thumbnail). */
export function posterArgs(
  video: string,
  png: string,
  format: Recipe['output']['format']
): string[] {
  return [
    ...BASE.filter((a) => a !== '-progress' && a !== 'pipe:1'),
    ...INPUT,
    '-f',
    format === 'mp4' ? 'mov' : 'matroska',
    '-i',
    video,
    '-frames:v',
    '1',
    '-n',
    png
  ]
}

/** Save for print's limits (Phase 14c; only that path: the Conversions panel keeps its own). */
export const PRINT_SCALE = { maxEdge: 20_000, maxPixels: 45_000_000 }

/**
 * Save for print (Phase 14c): one still scaled to `width` with the height
 * following, as the scale step does (Lanczos), into an RGBA PNG. Every
 * argument is fixed or a checked integer; the app trims the result to the
 * exact pixels afterwards (never stretching).
 */
export function printScaleArgs(
  input: string,
  demuxer: 'png_pipe' | 'jpeg_pipe' | 'webp_pipe',
  width: number,
  out: string
): string[] {
  if (!Number.isInteger(width) || width < 16 || width > PRINT_SCALE.maxEdge)
    throw new Error('That width can’t be used.')
  return [
    ...BASE,
    ...INPUT,
    '-f',
    demuxer,
    '-i',
    input,
    '-vf',
    `scale=${width}:-1:flags=lanczos,format=rgba`,
    '-frames:v',
    '1',
    '-n',
    out
  ]
}
