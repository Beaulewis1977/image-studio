// A checked recipe (shared/recipe.ts) → ffmpeg's argument list (Phase 7).
// Every argument is fixed here or a number from the checked recipe; file
// paths are only ever the app's own (each input after its own
// `-protocol_whitelist file,pipe` and `-i`, the output last after `-n`),
// never inside the filter graph. Phase 7b adds operations by adding entries
// to STEP_FILTERS / OUTPUT_ARGS.

import { OUTPUTS, type Recipe, type RecipeStep } from '@shared/recipe'

/** What the app knows about each input (from its asset record and its bytes). */
export interface InputFile {
  path: string
  /** ffmpeg's demuxer for it, from its bytes (sniffInput): always given with -f. */
  demuxer: Demuxer
  width: number
  height: number
  /** Animations and videos: one play, in ms. */
  durationMs?: number
}

export interface BuildContext {
  inputs: InputFile[]
  /** A new file in the app's own working folder (it doesn't exist yet). */
  outPath: string
  /** Which AV1 encoder the build has. */
  av1Encoder?: 'libsvtav1' | 'libaom-av1'
}

export interface Built {
  args: string[]
  /** How long the output is (for progress). */
  expectedMs: number
}

/**
 * The demuxers an input may be read with: one per format the app converts,
 * picked from the file's own bytes, never left to ffmpeg's probing (a file
 * named .png that's really a playlist or a concat list would otherwise make
 * ffmpeg open other files).
 */
export type Demuxer =
  'gif' | 'apng' | 'png_pipe' | 'jpeg_pipe' | 'webp_anim' | 'webp_pipe' | 'mov' | 'matroska'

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

/** One operation's filters (7a: trim, fps, scale). */
const STEP_FILTERS: Partial<{
  [K in RecipeStep['op']]: (s: Extract<RecipeStep, { op: K }>, video: boolean) => string[]
}> = {
  trim: (s) => [`trim=start=${sec(s.startMs)}:end=${sec(s.endMs)}`, 'setpts=PTS-STARTPTS'],
  fps: (s) => [`fps=${s.fps}`],
  // Height follows (even for video encoders); Lanczos for quality.
  scale: (s, video) => [`scale=${video ? even(s.width) : s.width}:${video ? -2 : -1}:flags=lanczos`]
}

function stepFilters(steps: RecipeStep[], video: boolean): string[] {
  const order: RecipeStep['op'][] = ['trim', 'fps', 'scale']
  const out: string[] = []
  for (const op of order) {
    const s = steps.find((x) => x.op === op)
    const f = STEP_FILTERS[op] as ((x: RecipeStep, v: boolean) => string[]) | undefined
    if (s && f) out.push(...f(s, video))
  }
  return out
}

/** GIF's loop field: 0 forever, -1 once, n: n more times. */
function gifLoop(plays: number): string {
  if (plays === 0) return '0'
  return plays === 1 ? '-1' : String(plays - 1)
}

/** The output's encoder arguments (7a: GIF, WebP, MP4, WebM VP9 / AV1). */
function outputArgs(r: Recipe, ctx: BuildContext): string[] {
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
        // WebP's loop count: 0 forever, else plays in all.
        '-loop',
        String(o.plays),
        '-an'
      ]
    case 'mp4':
      // Windows' own H.264 encoder (Media Foundation): no GPL code.
      return ['-c:v', 'h264_mf', '-b:v', '8M', '-movflags', '+faststart', '-an']
    case 'webm-vp9':
      return ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '32', '-row-mt', '1', '-an']
    case 'webm-av1':
      return ctx.av1Encoder === 'libaom-av1'
        ? ['-c:v', 'libaom-av1', '-crf', '35', '-b:v', '0', '-cpu-used', '6', '-an']
        : ['-c:v', 'libsvtav1', '-crf', '35', '-preset', '8', '-an']
    default:
      throw new Error(`${OUTPUTS[o.format].label} isn’t built yet.`)
  }
}

export function buildArgs(r: Recipe, ctx: BuildContext): Built {
  const spec = OUTPUTS[r.output.format]
  const video = spec.media === 'video'
  if (!ctx.inputs.length || ctx.inputs.length !== r.inputs.length)
    throw new Error('The inputs don’t match the recipe.')
  const args = [...BASE]
  const chain: string[] = []
  const fpsStep = r.steps.find((s) => s.op === 'fps')
  /** Output frame rate for GIF / WebP made from stills (`-r`). */
  let outRate: string | null = null
  let graph: string
  let expectedMs: number
  if (ctx.inputs.length === 1) {
    const f = ctx.inputs[0]
    args.push(...INPUT, '-f', f.demuxer, '-i', f.path)
    const trim = r.steps.find((s) => s.op === 'trim')
    expectedMs = trim ? trim.endMs - trim.startMs : (f.durationMs ?? 1000)
    graph = '[0:v]'
    // trim, fps, scale; a video gets a fixed rate before it's repeated.
    chain.push(...stepFilters(r.steps, video))
    if (video && !fpsStep) chain.push('fps=30')
  } else {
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
    const parts: string[] = []
    ctx.inputs.forEach((f, i) => {
      // No demuxer options: a still may be a PNG, a JPEG, a WebP or a
      // one-frame GIF (whose demuxer has no -framerate); timing is set below.
      args.push(...INPUT, '-f', f.demuxer, '-i', f.path)
      parts.push(
        `[${i}:v]trim=end_frame=1,scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,format=rgba[f${i}]`
      )
    })
    expectedMs = frameMs * ctx.inputs.length
    graph = `${parts.join(';')};${ctx.inputs.map((_, i) => `[f${i}]`).join('')}concat=n=${ctx.inputs.length}:v=1:a=0[c];[c]`
    chain.push('settb=1/1000', `setpts=N*${frameMs}`)
    // Always to a fixed rate (the picked one; videos 30; else one frame per
    // still), with the last frame kept its full length and the stream cut at
    // the exact end: the output's own rate conversion otherwise adds or drops
    // a frame (20 ms frames once came out as 4 frames / 80 ms).
    const fps = fpsStep ? String(fpsStep.fps) : video ? '30' : rate
    chain.push(
      `tpad=stop_mode=clone:stop_duration=${sec(frameMs)}`,
      `fps=${fps}`,
      `trim=end=${sec(expectedMs)}`
    )
    if (!video) outRate = fps
  }
  if (video) {
    // A video repeats the clip in the file (it can't loop by itself): after
    // the trim and the fixed frame rate, so the trimmed clip repeats.
    if (r.output.plays > 1) chain.push(`loop=loop=${r.output.plays - 1}:size=32767:start=0`)
    chain.push('scale=trunc(iw/2)*2:trunc(ih/2)*2', 'format=yuv420p')
    expectedMs *= r.output.plays
  }
  const body = chain.length ? chain.join(',') : 'null'
  if (r.output.format === 'gif')
    graph += `${body},split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3[out]`
  else graph += `${body}[out]`
  args.push(
    '-filter_complex',
    graph,
    '-map',
    '[out]',
    ...(outRate ? ['-r', outRate] : []),
    ...outputArgs(r, ctx),
    '-n',
    ctx.outPath
  )
  return { args, expectedMs }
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
