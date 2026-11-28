// A video's options against its model's capability map (Phase 9b): the
// nearest length, resolution and aspect ratio the model has, so only values
// it takes are ever sent (and the estimate is for exactly what's sent).
// Pure functions, shared by the main process and the composer.

import type { VideoCaps } from './providers/types'
import { DEFAULT_VIDEO_OPTIONS, type VideoOptionValues } from './types'

/** The options a video model is sent: each one a value its map lists. */
export function coerceVideoOptions(
  v: Partial<VideoOptionValues> | undefined,
  caps: VideoCaps | undefined
): VideoOptionValues {
  const want = { ...DEFAULT_VIDEO_OPTIONS, ...(v ?? {}) }
  if (!caps) return want
  const durations = caps.durations.length ? caps.durations : [want.duration]
  const duration = durations.reduce(
    (best, d) => (Math.abs(d - want.duration) < Math.abs(best - want.duration) ? d : best),
    durations.includes(caps.defaultDuration ?? -1) ? caps.defaultDuration! : durations[0]
  )
  const resolution = caps.resolutions.includes(want.resolution)
    ? want.resolution
    : (caps.resolutions[caps.resolutions.length - 1] ?? want.resolution)
  const aspectRatio = caps.aspectRatios.includes(want.aspectRatio)
    ? want.aspectRatio
    : (caps.aspectRatios[0] ?? want.aspectRatio)
  return { duration, resolution, aspectRatio }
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
