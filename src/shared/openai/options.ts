// Keeping options valid for the chosen model: when you pick another model,
// options it doesn't support move to the nearest one it does (and the app
// says what changed). Used by Settings now, and by the composer and project
// defaults later. Pure functions.

import type { ChatModelSettings, GenerationDefaults, ImageQuality, ReasoningEffort } from '../types'
import { sizeProblem, type ChatCapabilities, type ImageCapabilities } from './capabilities'

const QUALITY_ORDER: ImageQuality[] = ['low', 'medium', 'high', 'xhigh', 'max']

function nearestQuality(q: ImageQuality, allowed: ImageQuality[]): ImageQuality {
  if (allowed.includes(q)) return q
  if (q === 'auto') return allowed.includes('auto') ? 'auto' : allowed[0]
  // Down to the best quality the model has.
  for (let i = QUALITY_ORDER.indexOf(q); i >= 0; i--)
    if (allowed.includes(QUALITY_ORDER[i])) return QUALITY_ORDER[i]
  return allowed.includes('auto') ? 'auto' : allowed[0]
}

/** Formats that can't stream partial previews. */
export const NO_STREAM_FORMATS = ['gif', 'svg'] as const
/** Formats with a transparent background. */
export const ALPHA_FORMATS = ['png', 'webp'] as const

export interface Coerced<T> {
  value: T
  /** What was changed, in words ("Quality: XHigh → High"). */
  changes: string[]
}

const LABEL: Record<string, string> = {
  auto: 'Auto',
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  png: 'PNG',
  webp: 'WebP',
  jpeg: 'JPEG',
  gif: 'GIF',
  svg: 'SVG',
  opaque: 'Opaque',
  transparent: 'Transparent'
}
export const optionLabel = (v: string): string => LABEL[v] ?? v

/** Generation options made valid for a model's capabilities. */
export function coerceGeneration(
  g: GenerationDefaults,
  caps: ImageCapabilities
): Coerced<GenerationDefaults> {
  const changes: string[] = []
  const out = { ...g }
  const note = (what: string, from: string, to: string): void => {
    if (from !== to) changes.push(`${what}: ${optionLabel(from)} → ${optionLabel(to)}`)
  }
  const q = nearestQuality(out.quality, caps.qualities)
  note('Quality', out.quality, q)
  out.quality = q
  if (sizeProblem(out.size, caps)) {
    note('Size', out.size, 'auto')
    out.size = 'auto'
  }
  if (!caps.formats.includes(out.format)) {
    note('Format', out.format, 'png')
    out.format = 'png'
  }
  if (!caps.backgrounds.includes(out.background)) {
    note('Background', out.background, 'auto')
    out.background = 'auto'
  }
  if (
    out.background === 'transparent' &&
    !(ALPHA_FORMATS as readonly string[]).includes(out.format)
  ) {
    note('Background', out.background, 'auto')
    out.background = 'auto'
  }
  if (out.count > caps.maxCount) {
    changes.push(`Images: ${out.count} → ${caps.maxCount}`)
    out.count = caps.maxCount
  }
  // SVG output is one image per request.
  if (out.format === 'svg' && out.count !== 1) {
    changes.push(`Images: ${out.count} → 1 (SVG)`)
    out.count = 1
  }
  if (out.partialImages > caps.maxPartialImages) out.partialImages = caps.maxPartialImages
  return { value: out, changes }
}

/** The chat options made valid for a model. */
export function coerceChat(
  c: ChatModelSettings,
  caps: ChatCapabilities
): Coerced<ChatModelSettings> {
  if (
    c.reasoningEffort === 'default' ||
    caps.efforts.includes(c.reasoningEffort as ReasoningEffort)
  )
    return { value: c, changes: [] }
  return {
    value: { ...c, reasoningEffort: 'default' },
    changes: [`Reasoning effort: ${optionLabel(c.reasoningEffort)} → the model’s default`]
  }
}

/** Streaming previews apply to this format. */
export function canStream(format: string): boolean {
  return !(NO_STREAM_FORMATS as readonly string[]).includes(format)
}
