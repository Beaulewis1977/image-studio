// Google Gemini prices (paid tier, standard), checked 2026-11-24 against
// https://aistudio.google.com/docs/pricing.md and each model's page (video:
// 2026-11-28; Nano Banana 3: 2026-12-10). USD per 1M tokens. Google bills the models' thinking as output
// tokens, image models' pictures as image output tokens (a set number per
// size), and video as video output tokens (a set number per second at each
// resolution: Gemini Omni 1.2 Flash, 1,931 at 360p and 5,792 at 720p).
//
// Some prices change on a date (Gemini 4 Carbon and Argon on 2026-12-01,
// Gemini 3.8 and 3.6 Flash on 2027-01-01). The table the app uses is the one
// in effect today, switched a day early so it never counts low; costs are
// saved when each request is made, so earlier costs never change.

import { usage, type PriceEntry, type PriceTable } from '@shared/pricing'
import type { ImageDims, ImageOptions, RequestSize, VideoOptions } from '../types'
import type { UsageLine } from '@shared/providers/types'
import type { NewModel } from '@shared/new-models'
import {
  CHAT_MAX_INPUT,
  chatRow,
  GEMINI_ID,
  imageMaxOutput,
  imageOutputTokens,
  imageRow,
  videoRow,
  videoTokensPerSecond
} from './capabilities'

export const PRICES_CHECKED = '2026-12-10'
export const PRICE_SOURCES = [
  'https://aistudio.google.com/docs/pricing.md',
  'https://aistudio.google.com/docs/image-generation.md',
  'https://aistudio.google.com/docs/models/gemini-nano-banana-3.md',
  'https://aistudio.google.com/docs/models/gemini-omni-flash.md'
]

const M = 1_000_000

/** A price, and the one that replaces it from a date (YYYY-MM-DD, Google's "starting …"). */
interface Price {
  usd: number
  from?: { date: string; usd: number }
}

interface ChatPrices {
  input: Price
  cached: Price
  output: Price
}

const p = (usd: number, from?: [string, number]): Price =>
  from ? { usd, from: { date: from[0], usd: from[1] } } : { usd }

const CHAT: Record<string, ChatPrices> = {
  'gemini-4-carbon': {
    input: p(2, ['2026-12-01', 4]),
    cached: p(0.1, ['2026-12-01', 0.2]),
    output: p(10, ['2026-12-01', 20])
  },
  'gemini-4-argon': {
    input: p(2, ['2026-12-01', 4]),
    cached: p(0.1, ['2026-12-01', 0.2]),
    output: p(10, ['2026-12-01', 20])
  },
  'gemini-4-neon': { input: p(3), cached: p(0.15), output: p(15) },
  'gemini-4-hydrogen': { input: p(1.5), cached: p(0.075), output: p(7.5) },
  'gemini-3.8-flash': {
    input: p(0.75, ['2027-01-01', 1.5]),
    cached: p(0.075, ['2027-01-01', 0.15]),
    output: p(3.75, ['2027-01-01', 7.5])
  },
  'gemini-3.6-flash': {
    input: p(0.75, ['2027-01-01', 1.5]),
    cached: p(0.075, ['2027-01-01', 0.15]),
    output: p(3.75, ['2027-01-01', 7.5])
  },
  'gemini-3.5-flash-lite': { input: p(0.3), cached: p(0.03), output: p(2.5) },
  'gemini-3.1-flash-lite': { input: p(0.25), cached: p(0.025), output: p(1.5) },
  'gemini-2.5-flash-lite': { input: p(0.1), cached: p(0.01), output: p(0.4) }
}

interface ImagePrices {
  /** Text and image input. */
  input: number
  /** Text and thinking output. */
  output: number
  /** Image output tokens. */
  image: number
}

const IMAGE: Record<string, ImagePrices> = {
  // $0.0336 a 1K image, $0.0504 at 2K, $0.113 at 4K (Nano Banana 3's page).
  'gemini-nano-banana-3': { input: 1.5, output: 7.5, image: 30 },
  'gemini-nano-banana-2.1': { input: 1.5, output: 7.5, image: 30 },
  'gemini-3.1-flash-lite-image': { input: 0.25, output: 1.5, image: 30 },
  'gemini-3.1-flash-image': { input: 0.5, output: 3, image: 60 },
  'gemini-3-pro-image': { input: 2, output: 12, image: 120 },
  // "Text input and output is priced the same as Gemini 2.5 Flash" ($0.30 / $2.50);
  // "Image output is priced at $30 per 1,000,000 tokens" (1290 tokens a picture).
  'gemini-2.5-flash-image': { input: 0.3, output: 2.5, image: 30 }
}

interface VideoPrices {
  /** Text, image and video input. */
  input: number
  /** Text and thinking output. */
  output: number
  /** Video output tokens. */
  video: number
}

const VIDEO: Record<string, VideoPrices> = {
  'gemini-omni-1.2-flash': { input: 1.5, output: 9, video: 12 }
}

/** The day before a date (YYYY-MM-DD): a new price is used from then (a day early). */
function dayBefore(date: string): string {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/** Today as YYYY-MM-DD on this PC. */
function localDay(now: Date): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function priceOn(price: Price, now: Date): number {
  if (price.from && localDay(now) >= dayBefore(price.from.date)) return price.from.usd
  return price.usd
}

/** The table in effect on `now` (a price that changes soon is switched a day early). */
export function geminiPrices(now: Date = new Date()): PriceTable {
  const entries: PriceEntry[] = []
  const add = (model: string, unit: PriceEntry['unit'], usd: number): void => {
    entries.push({ model, unit, usd, per: M })
  }
  for (const [model, c] of Object.entries(CHAT)) {
    add(model, 'input_token', priceOn(c.input, now))
    add(model, 'cached_input_token', priceOn(c.cached, now))
    add(model, 'output_token', priceOn(c.output, now))
  }
  for (const [model, i] of Object.entries(IMAGE)) {
    add(model, 'image_text_input_token', i.input)
    add(model, 'image_input_token', i.input)
    add(model, 'output_token', i.output)
    add(model, 'image_output_token', i.image)
  }
  for (const [model, v] of Object.entries(VIDEO)) {
    add(model, 'input_token', v.input)
    add(model, 'output_token', v.output)
    add(model, 'video_output_token', v.video)
  }
  return { provider: GEMINI_ID, checked: PRICES_CHECKED, sources: PRICE_SOURCES, entries }
}

/** The price changes still to come (for the picker's note and Settings). */
export function upcomingChanges(now: Date = new Date()): { model: string; date: string }[] {
  const out: { model: string; date: string }[] = []
  for (const [model, c] of Object.entries(CHAT)) {
    const f = c.input.from ?? c.output.from
    if (f && localDay(now) < dayBefore(f.date)) out.push({ model, date: f.date })
  }
  return out
}

/** "$1.5 in · $7.5 out / 1M tokens" for a chat model (null when it isn't priced). */
export function chatHint(model: string, now: Date = new Date()): string | undefined {
  const c = CHAT[model]
  if (!c) return undefined
  const change = c.input.from && localDay(now) < dayBefore(c.input.from.date) ? c.input.from : null
  const base = `$${priceOn(c.input, now)} in · $${priceOn(c.output, now)} out / 1M tokens`
  return change ? `${base} (input $${change.usd} from ${change.date})` : base
}

// ─── Estimates and bounds ───────────────────────────────────────────────

export function roughTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / 4)
}

/**
 * An input image's tokens. Gemini 3 and 4 models: about 1,120 at the default
 * resolution, at most 2,240 (media-resolution.md). Gemini 2.5: 258 per
 * 768×768 tile, 258 for a picture up to 384×384 (tokens.md).
 */
function inputImageTokens(model: string, d: ImageDims, bound: boolean): number {
  if (!model.startsWith('gemini-2.5')) return bound ? 2_240 : 1_120
  // Unknown size: bounded as an 8192×8192 picture (121 tiles).
  if (!d.width || !d.height) return bound ? 121 * 258 : 4 * 258
  if (d.width <= 384 && d.height <= 384) return 258
  return Math.ceil(d.width / 768) * Math.ceil(d.height / 768) * 258
}

/** Tokens each item adds (roles, step markers), for the bound. */
const ITEM_TOKENS = 16

/** A chat turn (an estimate): its input, and a typical reply of ~800 output tokens. */
export function estimateChat(model: string, inputChars: number, imageInputs: number): UsageLine[] {
  const input = roughTokens(inputChars) + imageInputs * inputImageTokens(model, {}, false)
  return usage(
    'chat',
    { provider: GEMINI_ID, model },
    { input_token: input, output_token: 800 },
    input
  )
}

/** A new chat model's bound stops here (Google's lowest long-context threshold). */
export const NEW_MODEL_BOUND_TOKENS = 200_000

/**
 * Your two prices for a new chat model (1.9.0): Gemini chat usage is input
 * and output only (chatUsage: thinking counts as output), so they cover it.
 */
export function newModelPrices(model: string, s: NewModel): PriceEntry[] {
  return [
    ...(s.inputUsd !== null
      ? [{ model, unit: 'input_token' as const, usd: s.inputUsd, per: M }]
      : []),
    ...(s.outputUsd !== null
      ? [{ model, unit: 'output_token' as const, usd: s.outputUsd, per: M }]
      : [])
  ]
}

/** The most a chat request's input can cost (a token per byte); output: per token (the app bounds how many). */
export function boundChat(model: string, input: RequestSize): UsageLine[] | null {
  let tokens =
    input.bytes +
    ITEM_TOKENS * input.items +
    input.images.reduce((s, d) => s + inputImageTokens(model, d, true), 0)
  // With a PDF: the model's input limit (approved 2026-11-30).
  if (input.pdfs) {
    if (!chatRow(model)) return null
    tokens = Math.max(tokens, CHAT_MAX_INPUT)
  }
  // A new chat model (1.9.0): its long-context rates aren't known, so a
  // request past Google's lowest long-context line (200K input tokens,
  // pricing.md) has no bound (with the daily cap on, it isn't sent).
  if (!chatRow(model) && tokens > NEW_MODEL_BOUND_TOKENS) return null
  return usage(
    'chat',
    { provider: GEMINI_ID, model },
    { input_token: tokens, output_token: 1 },
    tokens
  )
}

/** Thinking an image model is expected to use per picture (an estimate; real usage shows the rest). */
const THINKING_ESTIMATE = 1_000

/**
 * One image request per picture: its estimate. An Upscale (1.10.0) counts no
 * thinking: Google says thinking has no effect there (it's billed as its
 * input image and the output at its size).
 */
export function estimateImage(
  model: string,
  o: ImageOptions,
  promptChars: number,
  inputs: number | ImageDims[],
  task?: 'upscale'
): UsageLine[] | null {
  const per = imageOutputTokens(model, o.extras.image_size as string | undefined)
  if (per === null) return null
  const list: ImageDims[] =
    typeof inputs === 'number' ? Array.from({ length: inputs }, () => ({})) : inputs
  const count = Math.max(1, o.count)
  const thinks =
    task !== 'upscale' && (!!imageRow(model)?.thinking || model === 'gemini-3-pro-image')
  return usage(
    'image',
    { provider: GEMINI_ID, model },
    {
      image_output_token: per * count,
      output_token: thinks ? THINKING_ESTIMATE * count : 0,
      image_text_input_token: roughTokens(promptChars) * count,
      image_input_token: list.reduce((s, d) => s + inputImageTokens(model, d, false), 0) * count
    }
  )
}

/**
 * The most an image request can cost (the daily cap's hard stop): its image
 * tokens, and the model's whole output limit as thinking and text (Google
 * doesn't document capping thinking for image models, so nothing caps it).
 */
export function boundImage(
  model: string,
  o: ImageOptions,
  promptBytes: number,
  inputs: ImageDims[]
): UsageLine[] | null {
  const sizes = imageRow(model)?.sizes
  if (!sizes) return null
  const per = imageOutputTokens(model, o.extras.image_size as string | undefined) ?? 0
  const count = Math.max(1, o.count)
  return usage(
    'image',
    { provider: GEMINI_ID, model },
    {
      image_output_token: per * count,
      output_token: imageMaxOutput(model) * count,
      image_text_input_token: (promptBytes + ITEM_TOKENS) * count,
      image_input_token: inputs.reduce((s, d) => s + inputImageTokens(model, d, true), 0) * count
    }
  )
}

// ─── Video (Phase 9b) ───────────────────────────────────────────────────

/** The length a video request sends (a whole number of seconds the model takes). */
export function videoSeconds(model: string, o: VideoOptions): number {
  const r = videoRow(model)
  const d = Math.round(o.duration ?? 0)
  if (!r) return Math.max(1, d)
  return Math.min(r.maxSeconds, Math.max(r.minSeconds, d || r.minSeconds))
}

/**
 * A video's estimate: its video tokens (a set number per second at its
 * resolution) and its input. Thinking isn't counted: Google doesn't say how
 * much a video model thinks (the bound counts it, and real usage replaces both).
 */
export function estimateVideo(
  model: string,
  o: VideoOptions,
  promptChars = 0,
  inputs = 0
): UsageLine[] | null {
  const tps = videoTokensPerSecond(model, o.resolution)
  if (tps === null) return null
  return usage(
    'video',
    { provider: GEMINI_ID, model },
    {
      video_output_token: tps * videoSeconds(model, o),
      input_token: roughTokens(promptChars) + inputs * 1_120
    }
  )
}

/**
 * The most a video can cost (the video budget's hard stop): its video
 * tokens, its input at a token per byte (images at their most, 2,240), and
 * the model's whole output limit as thinking and text (nothing documented
 * caps them).
 */
export function boundVideo(
  model: string,
  o: VideoOptions,
  promptBytes: number,
  inputs: number
): UsageLine[] | null {
  const r = videoRow(model)
  const tps = videoTokensPerSecond(model, o.resolution)
  if (!r || tps === null) return null
  return usage(
    'video',
    { provider: GEMINI_ID, model },
    {
      video_output_token: tps * videoSeconds(model, o),
      input_token: promptBytes + ITEM_TOKENS + inputs * 2_240,
      output_token: r.maxOutput
    }
  )
}
