// ffmpeg's state as Settings → Video & animation shows it (Phase 7).

export interface FfmpegEncoders {
  gif: boolean
  webp: boolean
  /** H.264 through Windows Media Foundation (MP4). */
  h264: boolean
  vp9: boolean
  av1: boolean
  /** Which AV1 encoder it has (SVT-AV1 preferred). */
  av1Encoder?: 'libsvtav1' | 'libaom-av1'
  /** Phase 7b (left out in facts saved by 0.7.0: not known, so tried). */
  apng?: boolean
  png?: boolean
  /** JPEG stills (mjpeg). */
  jpeg?: boolean
  /** Still WebP (libwebp). */
  webpStill?: boolean
  /** Sound (Phase 9b): ffmpeg's own AAC (MP4) and libopus (WebM). Left out in older facts: not known. */
  aac?: boolean
  opus?: boolean
}

/** Can this build make it? (A 7b encoder not in older saved facts: tried.) */
export function canEncode(
  enc: FfmpegEncoders | undefined,
  need: keyof Omit<FfmpegEncoders, 'av1Encoder'>
): boolean {
  if (!enc) return true
  return enc[need] ?? true
}

/** Why a video with sound can't be made with this build, or null when it can. */
export function audioProblem(
  enc: FfmpegEncoders | undefined,
  need: 'aac' | 'opus' | null
): string | null {
  if (!need || canEncode(enc, need)) return null
  return need === 'aac'
    ? 'Sound in an MP4 needs ffmpeg’s AAC encoder (aac), which this ffmpeg doesn’t have: mute the sound, or pick WebM.'
    : 'Sound in a WebM needs the Opus encoder (libopus), which this ffmpeg doesn’t have: mute the sound, or pick MP4.'
}

export interface FfmpegStatus {
  /** none: not set up; installing: downloading or checking; ready; broken: set up but it doesn't run. */
  state: 'none' | 'installing' | 'ready' | 'broken'
  /** download: the app's pinned build; own: an ffmpeg.exe you picked; fixtures: the fake one. */
  source?: 'download' | 'own' | 'fixtures'
  /** Where it is (on this PC; never sent to the phone). */
  path?: string
  version?: string
  license?: string
  encoders?: FfmpegEncoders
  /** Which of the toolkit's filters it has (left out: not checked yet, so tried). */
  filters?: string[]
  /** What went wrong, in words (a failed install, a check that failed). */
  problem?: string
  checkedAt?: number
  /** While installing: bytes so far / in all. */
  progress?: { received: number; total: number; step: 'download' | 'verify' | 'unpack' | 'check' }
  /** The build the app may download (shown before you agree). */
  pinned: {
    version: string
    bytes: number
    sha256: string
    host: string
    redirectHost: string
    license: string
    sourceUrl: string
    buildUrl: string
    licenseUrl: string
  }
}

/** The filters the toolkit's steps use (Phase 7b), checked once with -filters. */
export const TOOLKIT_FILTERS = [
  'minterpolate',
  'framerate',
  'xfade',
  'xstack',
  'hstack',
  'vstack',
  'tile',
  'reverse',
  'lutrgb',
  'hue',
  'unsharp',
  'gblur',
  'overlay',
  'colorchannelmixer',
  // Colour to transparent (Phase 14c): the key, and the lower of the two alphas.
  'colorkey',
  'blend',
  'alphaextract',
  'alphamerge'
] as const

/** Has this build that filter? (Not checked yet: tried.) */
export function hasFilter(filters: string[] | undefined, name: string): boolean {
  return !filters || filters.includes(name)
}
