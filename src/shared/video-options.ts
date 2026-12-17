// A video's options against its model's capability map (Phase 9b): the
// nearest length, resolution and aspect ratio the model has, so only values
// it takes are ever sent (and the estimate is for exactly what's sent).
// Pure functions, shared by the main process and the composer.
//
// 1.10.1: coerceVideoOptions is the one place a resolution's longest length
// is applied. Every clip's options go through it in the main process before
// the estimate, whatever their source (Settings, a project's defaults, a
// Regenerate, the chat's create_video, the phone), so a longer length is
// never estimated, OK'd or sent.

import { videoResolutionLabel } from './options'
import type { VideoCaps } from './providers/types'
import { DEFAULT_VIDEO_OPTIONS, type VideoOptionValues } from './types'

/**
 * Gemini Omni's lengths and options as Settings shows them when no video
 * model is chosen yet. The main process's capability map is the source; a
 * test keeps this the same as it.
 */
export const OMNI_VIDEO_FALLBACK: VideoCaps = {
  durations: Array.from({ length: 13 }, (_, i) => i + 3),
  defaultDuration: 5,
  resolutions: ['360p', '720p', '1080p', '4k'],
  longest: { '1080p': 12, '4k': 4 },
  aspectRatios: ['16:9', '9:16'],
  audio: true,
  imageToVideo: true,
  extras: []
}

/** The lengths a video model makes at this resolution (its longest there applied). */
export function videoDurations(caps: VideoCaps, resolution: string): number[] {
  const longest = caps.longest?.[resolution]
  if (longest === undefined) return caps.durations
  const fit = caps.durations.filter((d) => d <= longest)
  return fit.length ? fit : caps.durations.slice(0, 1)
}

/** The options a video model is sent: each one a value its map lists. */
export function coerceVideoOptions(
  v: Partial<VideoOptionValues> | undefined,
  caps: VideoCaps | undefined
): VideoOptionValues {
  const want = { ...DEFAULT_VIDEO_OPTIONS, ...(v ?? {}) }
  if (!caps) return want
  // A resolution it doesn't list falls back to the usual one (720p), else its
  // first: never to the last listed (1.10.1: that would be 4K, the dearest).
  const resolution = caps.resolutions.includes(want.resolution)
    ? want.resolution
    : caps.resolutions.includes(DEFAULT_VIDEO_OPTIONS.resolution)
      ? DEFAULT_VIDEO_OPTIONS.resolution
      : (caps.resolutions[0] ?? want.resolution)
  const listed = videoDurations(caps, resolution)
  const durations = listed.length ? listed : [want.duration]
  const duration = durations.reduce(
    (best, d) => (Math.abs(d - want.duration) < Math.abs(best - want.duration) ? d : best),
    durations.includes(caps.defaultDuration ?? -1) ? caps.defaultDuration! : durations[0]
  )
  const aspectRatio = caps.aspectRatios.includes(want.aspectRatio)
    ? want.aspectRatio
    : (caps.aspectRatios[0] ?? want.aspectRatio)
  return { duration, resolution, aspectRatio }
}

/** A clip's length and resolution as the estimate and the OK say them: "5 s, 720p". */
export function clipLabel(v: Pick<VideoOptionValues, 'duration' | 'resolution'>): string {
  return `${v.duration} s, ${videoResolutionLabel(v.resolution)}`
}

/** The most input images a video model takes (0: text only). */
export function videoMaxInputs(caps: VideoCaps | undefined): number {
  if (!caps?.imageToVideo) return 0
  return caps.maxInputImages ?? 1
}

/**
 * Why these input images can't go with this video (null: they can). Checked
 * before anything is sent, so a refusal costs nothing.
 */
export function videoInputProblem(
  label: string,
  caps: VideoCaps | undefined,
  inputs: number,
  duration: number
): string | null {
  const max = videoMaxInputs(caps)
  if (inputs > 0 && max === 0) return `${label} makes videos from text only: remove the images.`
  if (inputs > max)
    return `${label} takes at most ${max} image${max === 1 ? '' : 's'} (${inputs} were given).`
  if (inputs === 2 && caps?.twoImageMaxDuration && duration > caps.twoImageMaxDuration)
    return `With two images, ${label} makes at most ${caps.twoImageMaxDuration} s (they may be taken as the first and last frame). Pick ${caps.twoImageMaxDuration} s or less.`
  return null
}
