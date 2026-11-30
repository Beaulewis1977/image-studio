// A video's size, length, frame rate and frame count, read with the app's own
// ffmpeg (it keeps no ffprobe): its stream is copied to nowhere (`-c copy -f
// null`), so nothing is decoded or written, and the facts come from what
// ffmpeg prints about its input and its progress. Videos used to be saved
// without a size, so plans took them as 1024 × 1024 (a contact sheet of a
// 512 px clip came out twice its size; real-data check of PR #20).

import type { Asset } from '@shared/entities'
import type { Demuxer } from './recipe-args'

export interface VideoInfo {
  width: number
  height: number
  durationMs: number
  fps: number
  frames: number
  /** It has a sound track (Phase 9b: Gemini Omni's clips do). */
  audio?: boolean
}

/** The arguments: the input read as what its bytes are, its video stream copied to nowhere. */
export function videoInfoArgs(path: string, demuxer: Demuxer): string[] {
  return [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'info',
    '-nostats',
    '-progress',
    'pipe:1',
    '-protocol_whitelist',
    'file,pipe',
    '-f',
    demuxer,
    '-i',
    path,
    '-map',
    '0:v:0',
    '-c',
    'copy',
    '-f',
    'null',
    '-'
  ]
}

/**
 * The facts from ffmpeg's output: "Duration: 00:00:03.00" and the first
 * "Stream #0:0…: Video: h264 …, 512x512 […], … 30 fps" line (stderr), and the
 * last "frame=" and "out_time_us=" (stdout, -progress). Null when the size
 * can't be read.
 */
export function parseVideoInfo(stdout: string, stderr: string): VideoInfo | null {
  const stream = /Stream #0:\d+[^\n]*?: Video: ([^\n]*)/.exec(stderr)?.[1]
  if (!stream) return null
  const size = /(?:^|[ ,])(\d{2,5})x(\d{2,5})(?=[ ,[]|$)/.exec(stream)
  if (!size) return null
  const width = Number(size[1])
  const height = Number(size[2])
  const rate = Number(/([\d.]+) fps/.exec(stream)?.[1] ?? NaN)
  const dur = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(stderr)
  const durMs = dur ? Math.round(((+dur[1] * 60 + +dur[2]) * 60 + +dur[3]) * 1000) : NaN
  const last = (key: string): number => {
    const all = [...stdout.matchAll(new RegExp(`^${key}=(\\d+)`, 'gm'))]
    return all.length ? Number(all[all.length - 1][1]) : NaN
  }
  const frames = last('frame')
  const outMs = last('out_time_us') / 1000
  const durationMs = Number.isFinite(durMs) && durMs > 0 ? durMs : Math.round(outMs)
  const fps =
    Number.isFinite(rate) && rate > 0
      ? rate
      : frames > 0 && durationMs > 0
        ? Math.round((frames * 1000 * 100) / durationMs) / 100
        : NaN
  const audio = /Stream #0:\d+[^\n]*?: Audio: /.test(stderr)
  return {
    width,
    height,
    ...(audio ? { audio: true } : {}),
    durationMs: Number.isFinite(durationMs) ? durationMs : 0,
    fps: Number.isFinite(fps) ? fps : 0,
    frames: frames > 0 ? frames : Number.isFinite(fps) ? Math.round((fps * durationMs) / 1000) : 0
  }
}

/** A video's facts as record fields (each only when ffmpeg gave it). */
export function videoRecord(v: VideoInfo): Partial<Asset> {
  return {
    ...(v.width > 0 && v.height > 0 ? { width: v.width, height: v.height } : {}),
    ...(v.durationMs > 0 ? { durationMs: v.durationMs } : {}),
    ...(v.fps > 0 ? { fps: v.fps } : {}),
    ...(v.frames > 0 ? { frames: v.frames } : {}),
    ...(v.audio ? { audio: true } : {})
  }
}

/** The biggest clip a provider's answer may hold (its answer is capped at 128 MiB too). */
export const MAX_CLIP_BYTES = 128 * 1024 * 1024

/**
 * Bytes that are an MP4 (Phase 9b): an ISO-BMFF file that starts with a
 * whole `ftyp` box and is nothing but whole top-level boxes, end to end
 * (their sizes add up to the file's length exactly), with media in it (an
 * `mdat` box with something in it), no larger than a clip can be. A cut-off,
 * padded or header-only answer fails this and isn't saved.
 */
export function isMp4(b: Uint8Array): boolean {
  if (b.byteLength < 16 || b.byteLength > MAX_CLIP_BYTES) return false
  const u32 = (at: number): number =>
    ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
  const type = (at: number): string =>
    String.fromCharCode(b[at + 4], b[at + 5], b[at + 6], b[at + 7])
  if (type(0) !== 'ftyp' || u32(0) < 16) return false
  let at = 0
  let media = false
  while (at < b.byteLength) {
    if (at + 8 > b.byteLength || !/^[a-z0-9 ]{4}$/i.test(type(at))) return false
    let size = u32(at)
    let head = 8
    // 1: a 64-bit size follows; 0: the box runs to the end of the file.
    if (size === 1) {
      head = 16
      if (at + 16 > b.byteLength) return false
      size = u32(at + 8) * 2 ** 32 + u32(at + 12)
      if (size < 16) return false
    } else if (size === 0) size = b.byteLength - at
    else if (size < 8) return false
    if (type(at) === 'mdat' && size > head) media = true
    at += size
  }
  return at === b.byteLength && media
}
