// OpenAI's prices (Standard tier), bundled and dated, and the estimates the
// app shows before sending.
//
// Prices from https://developers.openai.com/api/docs/pricing (checked
// 2026-11-18; per 1M tokens). Requests with more than 272K input tokens use
// the "long context" column (https://developers.openai.com/api/docs/models/gpt-6.2-sol).
//
// Image output tokens: OpenAI publishes no per-image price for GPT-Image 2,
// 2.5 and 2.6, only a calculator in the image generation guide
// (https://developers.openai.com/api/docs/guides/image-generation#calculating-costs).
// imageOutputTokens() below is that calculator's formula, read from its page
// on 2026-11-18 (GptImageTokenCalculator.react.DYPC2yT7.js) and bundled here:
// the app never fetches it. Models before gpt-image-2 use the guide's own
// table ("Older-model pricing examples"). Each partial preview adds 100 image
// output tokens (the guide, "Partial images cost").

import { chatCapabilities, imageCapabilities, maxInputTokens } from './capabilities'
import type { NewModel } from '@shared/new-models'
import type { ImageDims, RequestSize } from '../types'
import type { PriceTable, PriceEntry } from '@shared/pricing'
import { familyOf, usage } from '@shared/pricing'
import type { PriceUnit, UsageLine } from '@shared/providers/types'
import type { ImageOptions } from '../types'
import { OPENAI_ID } from './ids'

export const PRICES_CHECKED = '2026-11-18'
export const PRICE_SOURCES = [
  'https://developers.openai.com/api/docs/pricing',
  'https://developers.openai.com/api/docs/guides/image-generation#calculating-costs'
]

/** The long-context threshold (input tokens per request). */
export const LONG_CONTEXT_TOKENS = 272_000

const M = 1_000_000

/** [model, input, output, cached input, 30m cache write, 12h cache write, long input, long output, long cached, long 30m, long 12h] */
type ChatRow = [
  string,
  number,
  number,
  (number | undefined)?,
  number?,
  number?,
  number?,
  number?,
  number?,
  number?,
  number?
]

const CHAT_ROWS: ChatRow[] = [
  ['gpt-6.2-astra', 8, 40, 0.4, 10, 20, 16, 60, 0.8, 20, 40],
  ['gpt-6.2-sol', 2, 10, 0.1, 2.5, 5, 4, 15, 0.2, 5, 10],
  ['gpt-6-astra', 10, 50, 1, 12.5, 25, 20, 75, 2, 25, 50],
  ['gpt-6.1-sol', 2, 10, 0.1, 2.5, 5, 4, 15, 0.2, 5, 10],
  ['gpt-6.1-terra', 1, 5, 0.05, 1.25, 2.5, 2, 7.5, 0.1, 2.5, 5],
  ['gpt-6-luna', 0.1, 0.5, 0.01, 0.125, 0.25, 0.2, 0.75, 0.02, 0.25, 0.5],
  ['gpt-6-sol', 2, 10, 0.2, 2.5, 5, 4, 15, 0.4, 5, 10],
  ['gpt-5.6-sol', 4, 20, 0.4, 5, 10, 8, 30, 0.8, 10, 20],
  ['gpt-5.6-terra', 2, 12, 0.2, 2.5, 5, 4, 18, 0.4, 5, 10],
  ['gpt-5.6-luna', 0.2, 1.2, 0.02, 0.25, 0.5, 0.4, 1.8, 0.04, 0.5, 1],
  ['gpt-5.5', 5, 30, 0.5, undefined, undefined, 10, 45, 1],
  ['gpt-5.4', 2.5, 15, 0.25, undefined, undefined, 5, 22.5, 0.5],
  ['gpt-5.5-pro', 30, 180, undefined, undefined, undefined, 60, 270],
  ['gpt-5.4-pro', 30, 180, undefined, undefined, undefined, 60, 270],
  ['gpt-5.4-mini', 0.75, 4.5, 0.075],
  ['gpt-5.2', 1.75, 14, 0.175],
  ['gpt-5.2-pro', 21, 168],
  ['gpt-5', 1.25, 10, 0.125],
  ['gpt-5-mini', 0.25, 2, 0.025],
  ['gpt-5-pro', 15, 120]
]

/** [model, image input, image output, cached image input, text input, text output, cached text input] */
type ImageRow = [string, number, number, number, number, number | undefined, number]

const IMAGE_ROWS: ImageRow[] = [
  ['gpt-image-2.6-sunburst', 8, 30, 2, 5, undefined, 1.25],
  ['gpt-image-2.6-flare', 8, 30, 2, 5, undefined, 1.25],
  ['gpt-image-2.5-sunburst', 8, 30, 2, 5, undefined, 1.25],
  ['gpt-image-2.5-flare', 8, 30, 2, 5, undefined, 1.25],
  ['gpt-image-2', 8, 30, 2, 5, undefined, 1.25],
  ['gpt-image-1.5', 8, 32, 2, 5, 10, 1.25],
  ['gpt-image-1-mini', 2.5, 8, 0.25, 2, undefined, 0.2],
  ['chatgpt-image-latest', 8, 32, 2, 5, 10, 1.25]
]

function entry(
  model: string,
  unit: PriceUnit,
  usd: number | undefined,
  long?: number
): PriceEntry[] {
  if (usd === undefined) return []
  return [
    {
      model,
      unit,
      usd,
      per: M,
      ...(long !== undefined
        ? { longContext: { aboveTokens: LONG_CONTEXT_TOKENS, usd: long } }
        : {})
    }
  ]
}

export function openaiPrices(): PriceTable {
  const entries: PriceEntry[] = []
  for (const [m, i, o, c, w30, w12, li, lo, lc, lw30, lw12] of CHAT_ROWS)
    entries.push(
      ...entry(m, 'input_token', i, li),
      ...entry(m, 'output_token', o, lo),
      ...entry(m, 'cached_input_token', c, lc),
      ...entry(m, 'cache_write_token', w30, lw30),
      ...entry(m, 'cache_write_long_token', w12, lw12)
    )
  for (const [m, ii, io, ic, ti, to, tc] of IMAGE_ROWS)
    entries.push(
      ...entry(m, 'image_input_token', ii),
      ...entry(m, 'image_output_token', io),
      ...entry(m, 'cached_image_input_token', ic),
      ...entry(m, 'image_text_input_token', ti),
      // gpt-image-1.5 and chatgpt-image-latest also list a text output price.
      ...entry(m, 'output_token', to),
      ...entry(m, 'cached_image_text_input_token', tc)
    )
  return { provider: OPENAI_ID, checked: PRICES_CHECKED, sources: PRICE_SOURCES, entries }
}

// ─── Image output tokens (the guide's calculator) ───────────────────────

const TILES_NEW: Record<string, number> = { low: 16, medium: 24, high: 48, xhigh: 64, max: 96 }
const TILES_V2: Record<string, number> = { low: 16, medium: 48, high: 96 }
/** GPT-Image 2.6's per-quality multiplier in the calculator. */
const MULT_26: Record<string, number> = { low: 4.2, medium: 3.3, high: 1, xhigh: 1, max: 1 }

/** Round half to even (the calculator's rounding for a .5 tile count). */
function roundHalfEven(x: number): number {
  const f = Math.floor(x)
  return x - f === 0.5 ? f + (f % 2) : Math.round(x)
}

/** The calculator's family: 'gpt-image-2.6', 'gpt-image-2.5' or 'gpt-image-2'. */
function calculatorFamily(model: string): 'gpt-image-2.6' | 'gpt-image-2.5' | 'gpt-image-2' | null {
  const f = familyOf(model)
  if (f.startsWith('gpt-image-2.6')) return 'gpt-image-2.6'
  if (f.startsWith('gpt-image-2.5')) return 'gpt-image-2.5'
  if (f === 'gpt-image-2') return 'gpt-image-2'
  return null
}

/** Models before gpt-image-2 (the guide's table). */
const OLD_TOKENS: Record<string, Record<string, number>> = {
  low: { '1024x1024': 272, '1024x1536': 408, '1536x1024': 400 },
  medium: { '1024x1024': 1056, '1024x1536': 1584, '1536x1024': 1568 },
  high: { '1024x1024': 4160, '1024x1536': 6240, '1536x1024': 6208 }
}

/**
 * Image output tokens for one image, or null when it can't be estimated
 * (`auto` quality or size depend on the image). For an estimate the app uses
 * the largest standard size for `auto` size and `high` for `auto` quality
 * (see estimateImage), so a guess is never low.
 */
export function imageOutputTokens(
  model: string,
  width: number,
  height: number,
  quality: string
): number | null {
  const fam = calculatorFamily(model)
  if (fam) {
    const tiles = (fam === 'gpt-image-2' ? TILES_V2 : TILES_NEW)[quality]
    if (tiles === undefined) return null
    const long = Math.max(width, height)
    const short = Math.min(width, height)
    const d = roundHalfEven(tiles / (long / short))
    const count = (width >= height ? tiles : d) * (width >= height ? d : tiles)
    const p = Math.ceil((count * (2e6 + width * height)) / 4e6)
    // Rounded up (the calculator rounds to nearest): 2.6 Flare low at
    // 1024×1024 is billed 824, where the calculator says 823 (your usage, 2026-12-02).
    return fam === 'gpt-image-2.6' ? Math.ceil(p * (MULT_26[quality] ?? 1)) : p
  }
  return OLD_TOKENS[quality]?.[`${width}x${height}`] ?? null
}

/**
 * How many frames a request's images have: GIF output's frame_count (its
 * default, 9, when not sent), else 1. OpenAI doesn't publish how GIF frames
 * are billed; each frame is counted as one image of the frame's size and
 * quality times GIF_FRAME_ESTIMATE (estimates) or GIF_FRAME_BOUND (the daily
 * cap's bound).
 */
export function framesOf(o: ImageOptions): number {
  if (o.format !== 'gif') return 1
  const n = o.extras.frameCount
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(16, Math.max(2, Math.round(n))) : 9
}

/**
 * A GIF frame against one image of its size and quality. Real usage
 * (2026-11-23, GPT-Image 2.6 Flare, low): 3 frames at 1024×640 used 1,584
 * output tokens, 528 a frame against the calculator's 449 (1.18×); 3 frames
 * at "auto" (512×512) used 555. The estimate is never below that, and the
 * daily cap's bound keeps a wider margin.
 */
export const GIF_FRAME_ESTIMATE = 1.25
export const GIF_FRAME_BOUND = 1.5

/** Output tokens for a request's frames (a GIF's at its factor; else one image each). */
function frameTokens(per: number, o: ImageOptions, factor: number): number {
  const frames = framesOf(o)
  return o.format === 'gif' ? Math.ceil(per * frames * factor) : per * frames
}

/**
 * SVG output: the author model's tokens, an app estimate (the docs give no
 * typical count; the real usage replaces it). With "Default" the author
 * isn't named, so its price is unknown and the gate asks first.
 */
export const SVG_AUTHOR_ESTIMATE = { input: 3_000, output: 8_000 }

function svgAuthorLines(o: ImageOptions): UsageLine[] {
  if (o.format !== 'svg') return []
  const m = o.extras.svgModel
  const model = typeof m === 'string' && m !== 'default' ? m : 'svg-author'
  return usage(
    'image',
    { provider: OPENAI_ID, model },
    { input_token: SVG_AUTHOR_ESTIMATE.input, output_token: SVG_AUTHOR_ESTIMATE.output }
  )
}

/** A text's tokens, roughly (4 characters each): for estimates only. */
export function roughTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / 4)
}

/** Tokens an input image adds, roughly (high detail, ~1–2 MP): for estimates only. */
export const ROUGH_IMAGE_INPUT_TOKENS = 1_500

/**
 * An input image's tokens for GPT Image 2, 2.5 and 2.6, whatever its size:
 * the most any of your edits was billed for one input (2026-11-19 to
 * 2026-12-02). This comes from your usage records, not OpenAI's docs, which
 * give no input rule for these models (the image generation guide: inputs
 * are always processed "at high fidelity", so input tokens "can be higher";
 * the vision guide's calculator "does not estimate their input or output
 * costs"; checked 2026-12-02). Billed: 512×512 → 1,024 each, 1024×768 → 768,
 * 1254×1254 → 1,521, 2048×2048 → 1,521 (2026-12-02, Flare: 1.6.0 counted
 * 4,916, so it asked too often for large inputs), an earlier image edited by
 * the built-in tool → 1,536 and 1,508. Small images cost more per pixel than
 * large ones, so the size isn't used. Also the least the daily cap's bound
 * counts for one (boundImage).
 */
export const GPT_IMAGE_INPUT_TOKENS = 1_536

/**
 * An input image's tokens, for an estimate (labelled so): GPT Image 2.x's
 * figure above; older models use the vision guide's patch count (32-pixel
 * patches, times the usual 1.2), or the rough figure when the size isn't known.
 */
export function estimateInputTokens(model: string, d: ImageDims): number {
  if (calculatorFamily(model)) return GPT_IMAGE_INPUT_TOKENS
  if (!d.width || !d.height) return ROUGH_IMAGE_INPUT_TOKENS
  return Math.ceil(Math.min(30_000, Math.ceil(d.width / 32) * Math.ceil(d.height / 32)) * 1.2)
}

/**
 * What one image request will use (an estimate, never below what it's
 * billed): image output tokens per image (plus every partial preview asked
 * for), the prompt's text at a token per character plus the request's
 * framing, and every image that goes (a mask or markup counted as one).
 * Returns null when the quality isn't known to the calculator.
 */
export function estimateImage(
  model: string,
  o: ImageOptions,
  promptChars: number,
  inputs: number | ImageDims[]
): UsageLine[] | null {
  const ref = { provider: OPENAI_ID, model }
  const list: ImageDims[] =
    typeof inputs === 'number' ? Array.from({ length: inputs }, () => ({})) : inputs
  const quality = !o.quality || o.quality === 'auto' ? 'high' : o.quality
  let w = 1536
  let h = 1024
  const m = /^(\d+)x(\d+)$/.exec(o.size ?? '')
  if (m) {
    w = Number(m[1])
    h = Number(m[2])
  }
  const per = imageOutputTokens(model, w, h, quality)
  if (per === null) return null
  const count = Math.max(1, o.count)
  const partials = o.format === 'gif' || o.format === 'svg' ? 0 : o.partialImages
  return [
    ...usage('image', ref, {
      image_output_token: (frameTokens(per, o, GIF_FRAME_ESTIMATE) + partials * 100) * count,
      image_text_input_token: Math.max(0, promptChars) + ITEM_TOKENS,
      image_input_token: list.reduce((s, d) => s + estimateInputTokens(model, d), 0)
    }),
    ...svgAuthorLines(o)
  ]
}

// ─── Upper bounds (the daily cap) ───────────────────────────────────────
//
// https://developers.openai.com/api/docs/guides/images-vision (checked
// 2026-11-18): an input image costs ceil(w/32) × ceil(h/32) patches (never
// more than 30,000: above that the request is refused), times the model's
// multiplier; resizing only ever lowers it. Models the table doesn't list get
// its largest multiplier. Tile-based models (GPT-5) cost less than this per
// pixel. GPT Image 2.x has no documented input rule, so its inputs are bounded
// the same way (with the largest multiplier).

const PATCH_LIMIT = 30_000
const MULTIPLIER: Record<string, number> = {
  'gpt-6-astra': 1.2,
  'gpt-5.6-sol': 1.2,
  'gpt-5.6-terra': 1.2,
  'gpt-5.6-luna': 1.2,
  'gpt-5.5': 1.2,
  'gpt-5.4': 1.2,
  'gpt-5.4-mini': 1.2,
  'gpt-5.2': 1.2,
  'gpt-5-mini': 1.2
}
const MAX_MULTIPLIER = 2.46
/** Tokens per request item for its role and framing (generous). */
const ITEM_TOKENS = 16

/** The most input tokens an image can cost for this model. */
export function imageInputTokenBound(model: string, d: ImageDims): number {
  const patches =
    d.width && d.height
      ? Math.min(PATCH_LIMIT, Math.ceil(d.width / 32) * Math.ceil(d.height / 32))
      : PATCH_LIMIT
  return Math.ceil(patches * (MULTIPLIER[familyOf(model)] ?? MAX_MULTIPLIER))
}

// Prompt caching is on by default, and for GPT-5.6 and later a cache write
// (30 minutes, the default lifetime; the app never asks for 12 hours) costs
// 1.25x the input rate: https://developers.openai.com/api/docs/guides/prompt-caching
// (checked 2026-11-19). Models with a cache-write price are bounded at it.
const CACHE_WRITE_MODELS = new Set(CHAT_ROWS.filter((r) => r[4] !== undefined).map((r) => r[0]))

/** The sizes "auto" can come back as (the Images reference's `size` on results). */
const AUTO_SIZES: [number, number][] = [
  [1024, 1024],
  [1536, 1024],
  [1024, 1536]
]

/**
 * The most a chat request's input can cost: the tokenizer works on bytes, so
 * a token is at least one UTF-8 byte; plus each item's framing and each
 * image's bound. The output line is one token (its price; the app bounds how
 * many).
 */
export function boundChat(model: string, input: RequestSize): UsageLine[] | null {
  let tokens =
    input.bytes +
    ITEM_TOKENS * input.items +
    input.images.reduce((s, d) => s + imageInputTokenBound(model, d), 0)
  // A PDF's tokens (its text and page images) can't be bounded from the
  // file: the request's input is bounded by the model's input limit (at the
  // long-context rate past 272K, from the price table). Approved 2026-11-30.
  if (input.pdfs) {
    const limit = maxInputTokens(model)
    if (!limit) return null
    tokens = Math.max(tokens, limit)
  }
  // A new chat model (1.9.0): its long-context rates (over 272K input tokens)
  // aren't known, so a request that may go past them has no bound (with the
  // daily cap on, it isn't sent).
  const known = !!chatCapabilities(model)
  if (!known && tokens > LONG_CONTEXT_TOKENS) return null
  // Every input token may be a cache write (at 1.25x) where the model charges
  // for them: a new model too (GPT-5.6 and later, newModelPrices).
  const unit =
    !known || CACHE_WRITE_MODELS.has(familyOf(model)) ? 'cache_write_token' : 'input_token'
  return usage('chat', { provider: OPENAI_ID, model }, { [unit]: tokens, output_token: 1 }, tokens)
}

/**
 * The most an image request can cost: the calculator's output tokens at the
 * highest quality the model has when it's "auto" (and the largest standard
 * size for "auto"), each preview, the prompt's bytes, and each input image's
 * bound (for GPT Image 2.x never below GPT_IMAGE_INPUT_TOKENS: a small image
 * is billed more than its patches).
 */
export function boundImage(
  model: string,
  o: ImageOptions,
  promptBytes: number,
  inputs: ImageDims[]
): UsageLine[] | null {
  const ref = { provider: OPENAI_ID, model }
  // GPT Image 1.5 (and chatgpt-image-latest) also bill text output, which has
  // no documented limit: no bound (with the daily cap on, it isn't sent).
  if (IMAGE_ROWS.some(([m, , , , , to]) => m === familyOf(model) && to !== undefined)) return null
  // SVG output: the author model's tokens have no documented limit (with the
  // daily cap on, it isn't sent).
  if (o.format === 'svg') return null
  const qualities = (imageCapabilities(model)?.qualities ?? ['high']).filter((q) => q !== 'auto')
  const quality = !o.quality || o.quality === 'auto' ? (qualities.at(-1) ?? 'high') : o.quality
  const m = /^(\d+)x(\d+)$/.exec(o.size ?? '')
  // "auto": the largest of the sizes it can come back as.
  const sizes: [number, number][] = m ? [[Number(m[1]), Number(m[2])]] : AUTO_SIZES
  const each = sizes.map(([w, h]) => imageOutputTokens(model, w, h, quality))
  if (each.some((t) => t === null)) return null
  const per = Math.max(...(each as number[]))
  const count = Math.max(1, o.count)
  const partials = o.format === 'gif' || o.format === 'svg' ? 0 : o.partialImages
  return usage('image', ref, {
    image_output_token: (frameTokens(per, o, GIF_FRAME_BOUND) + partials * 100) * count,
    image_text_input_token: promptBytes + ITEM_TOKENS,
    image_input_token: inputs.reduce(
      (s, d) =>
        s +
        Math.max(
          imageInputTokenBound(model, d),
          calculatorFamily(model) ? GPT_IMAGE_INPUT_TOKENS : 0
        ),
      0
    )
  })
}

/** A chat turn (an estimate): its input, and a typical reply of ~800 output tokens. */
export function estimateChat(model: string, inputChars: number, imageInputs: number): UsageLine[] {
  const input = roughTokens(inputChars) + imageInputs * ROUGH_IMAGE_INPUT_TOKENS
  return usage(
    'chat',
    { provider: OPENAI_ID, model },
    { input_token: input, output_token: 800 },
    input
  )
}

/**
 * Your two prices for a new chat model (1.9.0, approved 2026-12-13), in the
 * units the Responses API reports: input, and cached input at your input
 * price (never counted low); cache writes at 1.25× it (30 minutes, the
 * default) and 2.5× (12 hours; the app never asks for it): "For GPT-5.6 and
 * later, cache writes cost 1.25× the standard, uncached input-token rate for
 * the default 30-minute lifetime"
 * (https://developers.openai.com/api/docs/guides/prompt-caching, checked
 * 2026-12-12); output at your output price. Long-context rates aren't known
 * (boundChat keeps the daily cap a hard stop).
 */
export function newModelPrices(model: string, s: NewModel): PriceEntry[] {
  const out: PriceEntry[] = []
  if (s.inputUsd !== null) {
    const input = s.inputUsd
    out.push(
      { model, unit: 'input_token', usd: input, per: M },
      { model, unit: 'cached_input_token', usd: input, per: M },
      { model, unit: 'cache_write_token', usd: input * 1.25, per: M },
      { model, unit: 'cache_write_long_token', usd: input * 2.5, per: M }
    )
  }
  if (s.outputUsd !== null) out.push({ model, unit: 'output_token', usd: s.outputUsd, per: M })
  return out
}
