// Audio files you add for a video's sound (Phase 9b): MP3, WAV, M4A / AAC,
// Ogg (Vorbis or Opus) and FLAC. What a file is comes from its bytes (never
// its name), and ffmpeg is always told which demuxer to read it with, so a
// file that's really a playlist or anything else is never opened as one.
// Its length and streams are read with the app's own ffmpeg (its audio
// stream copied to nowhere: nothing decoded, nothing written).

import type { Demuxer } from './recipe-args'

/** The extensions "Add audio file…" offers. */
export const AUDIO_EXTS = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac'] as const

export interface SniffedAudio {
  demuxer: Extract<Demuxer, 'mp3' | 'wav' | 'aac' | 'ogg' | 'flac' | 'mov'>
  mime: string
  /** The extension the app's copy gets. */
  ext: string
}

/**
 * What an audio file is, from its first bytes (64 KB), or null when it's
 * none of the formats the app takes.
 */
export function sniffAudio(b: Uint8Array): SniffedAudio | null {
  const s = (from: number, to: number): string =>
    Buffer.from(b.subarray(from, to)).toString('latin1')
  if (s(0, 4) === 'fLaC') return { demuxer: 'flac', mime: 'audio/flac', ext: 'flac' }
  if (s(0, 4) === 'OggS')
    return s(28, 36) === 'OpusHead'
      ? { demuxer: 'ogg', mime: 'audio/ogg', ext: 'opus' }
      : { demuxer: 'ogg', mime: 'audio/ogg', ext: 'ogg' }
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WAVE')
    return { demuxer: 'wav', mime: 'audio/wav', ext: 'wav' }
  if (s(4, 8) === 'ftyp') return { demuxer: 'mov', mime: 'audio/mp4', ext: 'm4a' }
  // An ID3 tag first (MP3s, now and then raw AAC): what follows it says which.
  let at = 0
  if (s(0, 3) === 'ID3' && b.length >= 10) {
    const size =
      ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f)
    at = 10 + size + (b[5] & 0x10 ? 10 : 0)
    // A large tag (cover art) past the bytes read: an MP3 (ffmpeg checks it).
    if (at + 2 > b.length) return { demuxer: 'mp3', mime: 'audio/mpeg', ext: 'mp3' }
  }
  // A frame's sync word: layer bits 00 is AAC's ADTS, anything else MPEG audio.
  if (b[at] === 0xff && (b[at + 1] & 0xe0) === 0xe0)
    return (b[at + 1] & 0x06) === 0
      ? { demuxer: 'aac', mime: 'audio/aac', ext: 'aac' }
      : { demuxer: 'mp3', mime: 'audio/mpeg', ext: 'mp3' }
  if (at) return { demuxer: 'mp3', mime: 'audio/mpeg', ext: 'mp3' }
  return null
}

/** The arguments: the file read as what its bytes are, its first audio stream copied to nowhere. */
export function audioInfoArgs(path: string, demuxer: SniffedAudio['demuxer']): string[] {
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
    '0:a:0',
    '-c',
    'copy',
    '-f',
    'null',
    '-'
  ]
}

export interface AudioInfo {
  /** Its length (ms): the copied stream's end, else the file's "Duration". */
  durationMs: number
  /** It has a moving picture too (a video, not an audio file; cover art doesn't count). */
  video: boolean
}

/** The facts from ffmpeg's output, or null when it has no sound. */
export function parseAudioInfo(stdout: string, stderr: string): AudioInfo | null {
  if (!/Stream #0:\d+[^\n]*?: Audio: /.test(stderr)) return null
  const video = [...stderr.matchAll(/Stream #0:\d+[^\n]*?: Video: ([^\n]*)/g)].some(
    (m) => !/\(attached pic\)/.test(m[1])
  )
  const dur = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(stderr)
  const durMs = dur ? Math.round(((+dur[1] * 60 + +dur[2]) * 60 + +dur[3]) * 1000) : 0
  const outs = [...stdout.matchAll(/^out_time_us=(\d+)/gm)]
  const outMs = outs.length ? Math.round(Number(outs[outs.length - 1][1]) / 1000) : 0
  return { durationMs: outMs > 0 ? outMs : durMs, video }
}
