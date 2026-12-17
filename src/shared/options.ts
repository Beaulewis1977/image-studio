// Keeping options valid for the chosen model, whatever its provider: when you
// pick another model, options it doesn't support move to the nearest one it
// does (and the app says what changed). Used by Settings, the composer and
// (Phase 5) project defaults. Pure functions over the common capability types.

import type {
  ChatCaps,
  CustomSizeRules,
  ImageCaps,
  OptionSpec,
  OptionValue,
  SizeRules
} from './providers/types'

/** The image options the app keeps (Settings → Generation defaults, a session, a message). */
export interface ImageOptionValues {
  size: string
  quality: string
  count: number
  format: string
  background: string
  partialImages: number
  extras: Record<string, OptionValue>
}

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
  mp4: 'MP4',
  opaque: 'Opaque',
  transparent: 'Transparent',
  default: 'Default'
}
export const optionLabel = (v: string): string => LABEL[v] ?? v

/** A size Google makes with an upscaling step, as the app names it: "8K (upscaled by Google)". */
export const upscaledLabel = (size: string): string => `${size} (upscaled by Google)`

/**
 * A size as the app shows it (1.10.0): Google makes Nano Banana 3's 8K with
 * an upscaling step ("requires additional upsampling time"), so 8K always
 * reads "8K (upscaled by Google)", wherever it's offered or shown.
 */
export const sizeLabel = (size: string): string => (size === '8K' ? upscaledLabel(size) : size)

/**
 * A video resolution as the app shows it (1.10.1): Google makes Gemini Omni's
 * 1080p and 4K with an upscaling step (omni.md: "1080p output (upscaled)",
 * "4K output (upscaled)"; the API spells 4K `4k`), so they always read
 * "… (upscaled by Google)", wherever they're offered or shown. Only Omni
 * offers them in the app.
 */
export const videoResolutionLabel = (r: string): string =>
  r === '4k' ? upscaledLabel('4K') : r === '1080p' ? upscaledLabel(r) : r

/** A recorded option's value as the app shows it (What was sent, the gallery's details). */
export function optionValueLabel(key: string, v: unknown): string {
  if (key === 'image_size') return sizeLabel(String(v))
  if (key === 'resolution') return videoResolutionLabel(String(v))
  return typeof v === 'object' ? JSON.stringify(v) : String(v)
}

// ─── Sizes ──────────────────────────────────────────────────────────────

export function parseSize(size: string): { width: number; height: number } | null {
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(size.trim())
  if (!m) return null
  return { width: Number(m[1]), height: Number(m[2]) }
}

function customProblem(size: string, rules: CustomSizeRules): string | null {
  const s = parseSize(size)
  if (!s) return 'Write the size as WIDTHxHEIGHT, e.g. 1536x864.'
  const { width: w, height: h } = s
  if (w % rules.multipleOf || h % rules.multipleOf)
    return `Width and height must be multiples of ${rules.multipleOf}.`
  if (Math.max(w, h) > rules.maxEdge) return `Neither edge may be over ${rules.maxEdge} px.`
  if (Math.max(w, h) / Math.min(w, h) > rules.maxAspect)
    return `The aspect ratio must be between 1:${rules.maxAspect} and ${rules.maxAspect}:1.`
  const px = w * h
  if (px < rules.minPixels || px > rules.maxPixels)
    return `The total must be between ${rules.minPixels.toLocaleString('en-US')} and ${rules.maxPixels.toLocaleString('en-US')} pixels.`
  return null
}

/** Why a size isn't allowed for a model, or null when it is. */
export function sizeProblem(size: string, rules: SizeRules, label = 'This model'): string | null {
  if (rules.presets.includes(size)) return null
  if (!rules.custom)
    return `${label} only takes these sizes: ${rules.presets.filter((p) => p !== 'auto').join(', ')}.`
  return customProblem(size, rules.custom)
}

export function sizeIsExperimental(size: string, rules: SizeRules): boolean {
  const s = parseSize(size)
  const limit = rules.custom?.experimentalAbovePixels
  return !!s && !!limit && s.width * s.height > limit
}

// ─── Image options ──────────────────────────────────────────────────────

function nearestQuality(q: string, allowed: string[]): string {
  if (!allowed.length) return q
  if (allowed.includes(q)) return q
  if (q === 'auto') return allowed.includes('auto') ? 'auto' : allowed[allowed.length - 1]
  // Down to the best quality the model has (its list is worst to best).
  const ladder = ['low', 'medium', 'high', 'xhigh', 'max']
  for (let i = ladder.indexOf(q); i >= 0; i--) if (allowed.includes(ladder[i])) return ladder[i]
  return allowed.includes('auto') ? 'auto' : allowed[0]
}

function whenMet(
  when: Record<string, string[]> | undefined,
  values: Record<string, unknown>
): boolean {
  if (!when) return true
  return Object.entries(when).every(([k, vs]) => vs.includes(String(values[k])))
}

/** Is this extra option shown (and sent) with these values? */
export function extraApplies(spec: OptionSpec, values: ImageOptionValues): boolean {
  return whenMet(spec.when, { ...values, ...values.extras })
}

/** An extra option's value made valid for its spec (its default when missing or out of range). */
export function coerceExtra(spec: OptionSpec, v: OptionValue | undefined): OptionValue {
  if (spec.kind === 'choice')
    return typeof v === 'string' && spec.choices.some((c) => c.value === v) ? v : spec.default
  if (spec.kind === 'number') {
    if (typeof v !== 'number' || !Number.isFinite(v)) return spec.default
    return Math.min(spec.max, Math.max(spec.min, v))
  }
  return typeof v === 'boolean' ? v : spec.default
}

/** Formats with transparency (PNG and WebP unless the model says otherwise). */
export function alphaFormats(caps: ImageCaps): string[] {
  return caps.alphaFormats ?? ['png', 'webp']
}

/** This format can stream partial previews on this model. */
export function canPreview(format: string, caps: ImageCaps): boolean {
  return caps.maxPartialImages > 0 && !(caps.noPreviewFormats ?? []).includes(format)
}

/**
 * Image options made valid for a model's capabilities. `forEdit`: the
 * request edits images (formats only for new images move to PNG).
 */
/**
 * The format asked for, refused by the provider for this model for now
 * (e.g. GIF without OpenAI's GIF preview): what to tell you, or null. A send
 * (a queued one too) that asks for it stops, uncharged, until you pick
 * another format: coerceImageOptions would quietly make a PNG instead.
 */
export function refusedFormat(
  g: Pick<ImageOptionValues, 'format'>,
  caps: ImageCaps | undefined,
  label = 'this model'
): string | null {
  const why = caps?.refusedFormats?.[g.format]
  if (!why) return null
  return `${optionLabel(g.format)} isn’t available on ${label} now: ${why}. Pick another format in Options and send it again. Nothing was sent or charged.`
}

export function coerceImageOptions(
  g: ImageOptionValues,
  caps: ImageCaps,
  label = 'This model',
  forEdit = false
): Coerced<ImageOptionValues> {
  const changes: string[] = []
  const out: ImageOptionValues = { ...g, extras: { ...g.extras } }
  const note = (what: string, from: string, to: string): void => {
    if (from !== to) changes.push(`${what}: ${optionLabel(from)} → ${optionLabel(to)}`)
  }
  if (caps.qualities.length) {
    const q = nearestQuality(out.quality, caps.qualities)
    note('Quality', out.quality, q)
    out.quality = q
  }
  if (sizeProblem(out.size, caps.sizes, label)) {
    const to = caps.sizes.presets[0] ?? 'auto'
    note('Size', out.size, to)
    out.size = to
  }
  const formats = forEdit
    ? caps.formats.filter((f) => !(caps.generateOnlyFormats ?? []).includes(f))
    : caps.formats
  if (formats.length && !formats.includes(out.format)) {
    const to = formats[0]
    note('Format', out.format, to)
    out.format = to
  }
  if (caps.backgrounds.length && !caps.backgrounds.includes(out.background)) {
    const to = caps.backgrounds.includes('auto') ? 'auto' : caps.backgrounds[0]
    note('Background', out.background, to)
    out.background = to
  }
  if (out.background === 'transparent' && !alphaFormats(caps).includes(out.format)) {
    const to = caps.backgrounds.includes('auto') ? 'auto' : 'opaque'
    note('Background', out.background, to)
    out.background = to
  }
  const max = Math.max(1, caps.maxCount)
  if (out.count > max) {
    changes.push(`Images: ${out.count} → ${max}`)
    out.count = max
  }
  if (out.count < 1) out.count = 1
  // Formats that make one image per request (e.g. SVG).
  if ((caps.singleImageFormats ?? []).includes(out.format) && out.count > 1) {
    changes.push(`Images: ${out.count} → 1 (${optionLabel(out.format)})`)
    out.count = 1
  }
  if (out.partialImages > caps.maxPartialImages) out.partialImages = caps.maxPartialImages
  if (out.partialImages < 0) out.partialImages = 0
  // Extras this model doesn't take (or can't use: not confirmed in the docs,
  // refused by the provider) are dropped, and said so.
  const usable = new Map(caps.extras.filter((x) => !x.unavailable).map((x) => [x.id, x]))
  for (const [id, before] of Object.entries(out.extras)) {
    if (usable.has(id)) continue
    delete out.extras[id]
    const spec = caps.extras.find((x) => x.id === id)
    changes.push(
      `${spec?.label ?? id.charAt(0).toUpperCase() + id.slice(1)}: not used with ${label}${spec?.unavailable ? ` (${spec.unavailable.toLowerCase()})` : ''} (was ${optionLabel(String(before))})`
    )
  }
  for (const spec of usable.values()) {
    const before = out.extras[spec.id]
    const after = coerceExtra(spec, before)
    if (before !== undefined && before !== after)
      changes.push(`${spec.label}: ${optionLabel(String(before))} → ${optionLabel(String(after))}`)
    out.extras[spec.id] = after
  }
  return { value: out, changes }
}

/** The extras to send: only those that apply with these values. */
export function appliedExtras(
  values: ImageOptionValues,
  caps: ImageCaps
): Record<string, OptionValue> {
  const out: Record<string, OptionValue> = {}
  for (const spec of caps.extras)
    if (!spec.unavailable && extraApplies(spec, values))
      out[spec.id] = coerceExtra(spec, values.extras[spec.id])
  return out
}

// ─── Chat options ───────────────────────────────────────────────────────

/** Every reasoning effort, least to most. */
export const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

const EFFORT_LABEL: Record<string, string> = {
  none: 'None (instant)',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  default: 'Default'
}

/** A reasoning effort's name in the pickers ("Extra high"). */
export const effortLabel = (v: string): string => EFFORT_LABEL[v] ?? optionLabel(v)

/** "Default (Medium)", or just "Default" when the docs don't say which it is. */
export function defaultEffortLabel(efforts: NonNullable<ChatCaps['efforts']>): string {
  return efforts.defaultUnconfirmed ? 'Default' : `Default (${effortLabel(efforts.default)})`
}

/** The allowed effort closest to `effort` (the lower one on a tie: it costs less). */
export function nearestEffort(effort: string, allowed: readonly string[]): string | null {
  if (!allowed.length) return null
  if (allowed.includes(effort)) return effort
  const order = EFFORT_ORDER as readonly string[]
  const at = order.indexOf(effort)
  if (at < 0) return allowed[0]
  let best: string | null = null
  let dist = Infinity
  for (const a of allowed) {
    const d = Math.abs(order.indexOf(a) - at)
    if (d < dist || (d === dist && best !== null && order.indexOf(a) < order.indexOf(best))) {
      best = a
      dist = d
    }
  }
  return best
}

/** A reasoning effort made valid for a chat model: the nearest one it allows ('default': the model's own). */
export function coerceEffort(effort: string, caps: ChatCaps | undefined): Coerced<string> {
  if (effort === 'default' || caps?.efforts?.values.includes(effort))
    return { value: effort, changes: [] }
  const next = caps?.efforts ? nearestEffort(effort, caps.efforts.values) : null
  if (next)
    return {
      value: next,
      changes: [`Reasoning effort: ${effortLabel(effort)} → ${effortLabel(next)}`]
    }
  return {
    value: 'default',
    changes: [`Reasoning effort: ${effortLabel(effort)} → the model’s default`]
  }
}
